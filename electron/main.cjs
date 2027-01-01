/**
 * The desktop shell.
 *
 * Thin on purpose: every feature lives in the web UI the orchestrator serves, so this
 * process does exactly three jobs — supervise that server as a child process, wrap the
 * page in a window whose top bar is the title bar, and keep a tray presence so "is
 * anything working" is answerable without opening the window.
 *
 * The supervisor is what makes the settings dialog's "Save & restart" seamless: the
 * server exits with code 75 (EX_TEMPFAIL, mirrored from src/web/server.ts) to mean
 * "start me again with the new config", and any other non-zero exit is a crash —
 * restarted a bounded number of times, then reported, because a crash loop that
 * restarts itself forever is worse than a window that says what broke.
 *
 * Quitting the shell kills the server child; the Docker box keeps running — it is a
 * separate daemon and always was. The tray's quit item says so.
 */

const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Notification,
  Tray,
  dialog,
  nativeImage,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  session,
  shell,
} = require("electron");
const { execFile, spawn } = require("node:child_process");
const { HOME_REFUSED_EXIT, homeRefusal } = require("./home-refused.cjs");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { attachPersonalAuth, desktopAuth } = require("./ui-auth.cjs");
const { restrictClipboard } = require("./clipboard-permissions.cjs");
const { dockSignals, shellWordsReader } = require("./dock-signals.cjs");
const { syncLoginItem } = require("./login-item.cjs");
const { bundleIdentity, bundleRoot, loginItemIdentityNotice } = require("./code-identity.cjs");
const { windowOpenAction } = require("./external-links.cjs");
const { systemKeychain } = require("./keychain.cjs");
const { connectionStore } = require("./organisations.cjs");
const { measure, pageJourneys } = require("./journeys.cjs");
const { organisationWindows, signInWindow } = require("./organisation-windows.cjs");
const { installationViews } = require("./installation-views.cjs");
const { MachineUseRefused, machineUseCalls, machineUseStore, runsPersonalInstallation, startupUse } = require("./machine-use.cjs");
const { JoinRefused, NODE_KEYCHAIN_SERVICE, NODE_REVOKED_EXIT, NodeRefused, organisationNode } = require("./organisation-node.cjs");
const { createMobileSleepGuard } = require("./mobile-sleep.cjs");
const { logsDir, serverLog } = require("./shell-logs.cjs");
const { thisComputerCalls, thisComputerDaemon } = require("./this-computer.cjs");
/**
 * The UI credential of the personal installation, made the first time it is needed — when the
 * personal installation starts — and not when the shell loads: desktopAuth writes
 * ~/.agentbox/ui-token, and a first run that has not chosen yet, or an organisation node, has no
 * ~/.agentbox (INV-1696).
 */
let desktopAuthValue = null;
const personalAuth = () => (desktopAuthValue ??= desktopAuth());
const uiAuth = {
  get token() { return personalAuth().token; },
  get headers() { return personalAuth().headers; },
  bootstrapUrl: base => personalAuth().bootstrapUrl(base),
  reloadUrl: (currentUrl, base) => personalAuth().reloadUrl(currentUrl, base),
};

const PORT = Number(process.env.LUMENBOX_PORT || 7777);
const PAGE = `http://127.0.0.1:${PORT}/`;
/** Mirrors RESTART_EXIT_CODE in src/web/server.ts. */
const RESTART_EXIT_CODE = 75;
const REPO = path.join(__dirname, "..");
/** What proves a request to the personal server is this app's main process (INV-2393): made at launch, handed to the server on a pipe, never to a page. */
const SHELL_TOKEN = require("node:crypto").randomBytes(32).toString("hex");

let serverChild = null;
let mainWindow = null;
let tray = null;
/** The first level (INV-1691): which installation the main window shows. */
let installations = null;
let quitting = false;
let health;
let crashRestarts = 0;
/** The last lines the server wrote, for the dialog when it will not stay up. */
let recentLog = [];

function log(line) {
  console.log(`[shell] ${line}`);
}

function agentboxHome() {
  return process.env.AGENTBOX_HOME || path.join(os.homedir(), ".agentbox");
}

function configFilePath() {
  return process.env.AGENTBOX_CONFIG || path.join(agentboxHome(), "config.json");
}

function applyStartupItemSettings() {
  if (process.platform !== "darwin" && process.platform !== "win32") return;
  try {
    const result = syncLoginItem(app, configFilePath());
    if (result === "on" || result === "off") log(`startup item turned ${result}`);
    // A registration that just happened under an ad-hoc signature is the moment another Login
    // Items row appears; say so where the person reads the shell log.
    if (result === "on" && process.platform === "darwin") {
      const bundle = bundleRoot(process.execPath);
      const notice = bundle === "" ? undefined : loginItemIdentityNotice(bundleIdentity(bundle));
      if (notice) log(notice);
    }
  } catch (err) {
    log(`could not apply startup item: ${err.message}`);
  }
}

/**
 * Starts the orchestrator's web server as a child.
 *
 * Run through Electron's own binary in Node mode (ELECTRON_RUN_AS_NODE), so the shell
 * does not depend on a system Node being installed or being the right version. Provider
 * and key come from ~/.agentbox/config.json — the settings dialog writes it, the CLI
 * reads it — so the shell passes no flags of its own.
 */
/**
 * The PATH a Finder-launched app gets is `/usr/bin:/bin:/usr/sbin:/sbin` — no Docker, no
 * Homebrew, no OrbStack — so the server child could not run `docker inspect` and reported
 * the box unavailable while it was up. Found on the first launch by double-click rather
 * than from a terminal; the one launch a new person makes.
 */
function withToolPath(env) {
  const home = os.homedir();
  const extra = [
    "/usr/local/bin",
    "/opt/homebrew/bin",
    path.join(home, ".docker", "bin"),
    path.join(home, ".orbstack", "bin"),
    "/Applications/Docker.app/Contents/Resources/bin",
    "/Applications/OrbStack.app/Contents/MacOS/xbin",
  ];
  const current = (env.PATH || "").split(":").filter(Boolean);
  const merged = [...current];
  for (const dir of extra) if (!merged.includes(dir) && fs.existsSync(dir)) merged.push(dir);
  return { ...env, PATH: merged.join(":") };
}

/** The shell's logs directory (electron/shell-logs.cjs: ~/Library/Logs/LumenBox unless LUMENBOX_LOGS_DIR names another). */
const LOG_DIR = logsDir(process.env, os.homedir());
const appendServerLog = serverLog(LOG_DIR);

function startServer() {
  const cli = path.join(REPO, "src", "cli.ts");
  serverChild = spawn(
    process.execPath,
    ["--experimental-transform-types", cli, "web", "--port", String(PORT), "--desktop"], // --desktop: this is the desktop app, so a first start makes the Owner (INV-1685)
    {
      cwd: REPO,
      // The shell token (INV-2393) goes on a pipe of its own, fd 3, which the server reads once: never in an environment a command could print.
      env: withToolPath({ ...process.env, ELECTRON_RUN_AS_NODE: "1", AGENTBOX_SHELL_FD: "3", ...(uiAuth.token ? { AGENTBOX_UI_TOKEN: uiAuth.token } : {}) }),
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    }
  );
  serverChild.stdio[3].end(`${SHELL_TOKEN}\n`);

  const remember = chunk => {
    const text = String(chunk);
    process.stdout.write(text);
    appendServerLog(text);
    recentLog = recentLog.concat(text.split("\n").filter(l => l.trim() !== "")).slice(-30);
  };
  serverChild.stdout.on("data", remember);
  serverChild.stderr.on("data", remember);

  const child = serverChild;
  serverChild.on("exit", (code, signal) => {
    serverChild = null;
    if (quitting) return;

    if (code === HOME_REFUSED_EXIT) {
      // The data is newer than this app, or could not be upgraded (docs/05 §2.0). Starting again changes
      // nothing, so no retry: the server's own sentence is shown, once its output has all arrived, and the app quits.
      child.once("close", () => {
        const refusal = homeRefusal(recentLog);
        log(`server refused the home: ${refusal.message}`);
        health.failed();
        dialog.showErrorBox(refusal.title, refusal.message);
        app.quit();
      });
      return;
    }

    if (code === RESTART_EXIT_CODE) {
      // The settings dialog asked for this. Not a crash; the counter resets.
      log("server asked to be restarted (new config)");
      applyStartupItemSettings();
      updateTrayMenu();
      crashRestarts = 0;
      startServer();
      whenServerReady(() => { reloadPersonalPage(); restartSupervision(); void thisComputer.daemon.sync(); });
      return;
    }

    log(`server exited (code ${code}, signal ${signal})`);
    if (code !== 0 && crashRestarts >= 0) health.crash();
    crashRestarts += 1;
    if (crashRestarts <= 3) {
      setTimeout(() => {
        startServer();
        whenServerReady(() => reloadPersonalPage());
      }, 1000 * crashRestarts);
      return;
    }
    // A server that dies every time it starts will not be fixed by a fourth start.
    dialog.showErrorBox(
      "The LumenBox server will not stay up",
      `It exited ${crashRestarts} times in a row. Last output:\n\n${recentLog.join("\n")}`
    );
  });
}

// ── supervision ───────────────────────────────────────────────────────────────
// The watchdog and the supervisor's run queue, as one child beside the server (INV-1527): outside
// the server, so a server that hangs is seen, but started and stopped with the app so nobody
// installs a service. What a person should hear arrives as `@@notify {json}` lines.

const SUPERVISION_LOG = path.join(LOG_DIR, "supervision.log");
let supervisionChild = null;
let supervisionRestarts = 0;
let supervisionDeliberate = false;

function appendSupervisionLog(line) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(SUPERVISION_LOG) && fs.statSync(SUPERVISION_LOG).size > 5 * 1024 * 1024) fs.renameSync(SUPERVISION_LOG, `${SUPERVISION_LOG}.1`);
    fs.appendFileSync(SUPERVISION_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

function startSupervision() {
  if (quitting || supervisionChild) return;
  const cli = path.join(REPO, "src", "cli.ts");
  const startedAt = Date.now();
  supervisionChild = spawn(process.execPath, ["--experimental-transform-types", cli, "supervision", "--url", `http://127.0.0.1:${PORT}`], {
    cwd: REPO,
    env: withToolPath({ ...process.env, ELECTRON_RUN_AS_NODE: "1", ...(uiAuth.token ? { AGENTBOX_UI_TOKEN: uiAuth.token } : {}) }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let pending = "";
  const onData = chunk => {
    pending += String(chunk);
    let end = pending.indexOf("\n");
    while (end >= 0) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      end = pending.indexOf("\n");
      if (line.startsWith("@@notify ")) {
        try {
          const message = JSON.parse(line.slice("@@notify ".length));
          notify(String(message.title ?? "LumenBox"), String(message.body ?? ""));
        } catch {}
        appendSupervisionLog(`notified: ${line.slice("@@notify ".length)}`);
      } else if (line.trim() !== "") {
        appendSupervisionLog(line);
      }
    }
  };
  supervisionChild.stdout.on("data", onData);
  supervisionChild.stderr.on("data", onData);
  updateTrayMenu();
  supervisionChild.on("exit", (code, signal) => {
    supervisionChild = null;
    updateTrayMenu();
    if (quitting) return;
    if (supervisionDeliberate || code === RESTART_EXIT_CODE) {
      // Asked for (new settings, from the shell or the process itself): not a crash.
      supervisionDeliberate = false;
      startSupervision();
      return;
    }
    log(`supervision exited (code ${code}, signal ${signal})`);
    if (Date.now() - startedAt > 10 * 60_000) supervisionRestarts = 0;
    supervisionRestarts += 1;
    if (supervisionRestarts <= 5) {
      setTimeout(startSupervision, 2000 * supervisionRestarts);
      return;
    }
    notify("LumenBox supervision stopped", `It exited five times in a row. See ${SUPERVISION_LOG}.`);
  });
}

/** New settings: the supervision child reads them at start, so it starts again. */
function restartSupervision() {
  if (!supervisionChild) return startSupervision();
  supervisionDeliberate = true;
  supervisionChild.kill();
}

/**
 * System notifications, from the server's own event stream.
 *
 * Exactly three kinds of thing leave the page and reach the OS (INV-1626): an agent that
 * started waiting on the person (a consent, a question, a spend pause — "needs you", with
 * sound), a turn that ended with something new to read while nobody was looking ("done",
 * silent), and the box or server going away. Everything else stays in the activity feed,
 * because a notification channel that carries everything carries nothing.
 */
let eventsRequest = null;
/** Agents with a turn in flight, from the server's event stream: the memory guard
 *  waits out a live turn before reloading the page under it. */
const busyAgents = new Set();

function windowIsVisible() {
  return mainWindow !== null && mainWindow.isVisible() && mainWindow.isFocused();
}

function notify(title, body, options = {}) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body: body.slice(0, 240), silent: options.silent === true });
  // Clicking opens the window on what the notice was about: the agent, or the organisation.
  notification.once("click", () => {
    void measure(health.journey, "notification", async () => {
      createWindow();
      if (options.installationId) return installations?.show(options.installationId);
      const selected = await installations?.select("personal");
      if (!options.agentId) return selected;
      return mainWindow?.webContents.executeJavaScript(`select(${JSON.stringify(options.agentId)})`);
    }).catch(() => {});
  });
  notification.show();
}

function measuredSignIn(address, options) {
  return measure(health.journey, "login", () => signInWindow(address, options));
}

/**
 * The agents as the server last reported them, with their facts (INV-1625): the dock badge is
 * the unread they carry, and a change between two reports is what a notification is about
 * (INV-1626). Read every ten seconds and right after a turn ends or a consent is asked for, so
 * the badge moves with the window closed. The joined organisations' counts join the same badge,
 * and an organisation that starts owing the person something gets its own notice (INV-1709,
 * dock-signals.cjs).
 */
const signals = dockSignals({
  setBadge: count => { if (process.platform === "darwin") app.setBadgeCount(count); },
  notify,
  focused: () => windowIsVisible(),
  words: shellWordsReader({
    execPath: process.execPath,
    repo: REPO,
    languages: () => app.getPreferredSystemLanguages(),
    choice: () => session.defaultSession.cookies.get({ url: PAGE, name: "lumen-lang" }).then(found => found[0]?.value, () => ""),
  }),
  log,
});

function readAgentFacts() {
  http.get(`${PAGE}api/state`, { headers: uiAuth.headers }, response => {
    let body = "";
    response.on("data", chunk => { body += String(chunk); });
    response.on("end", () => {
      let agents;
      try { agents = JSON.parse(body).agents || []; } catch { return; }
      signals.agentsRead(agents);
    });
  }).on("error", () => {});
}

function watchEvents() {
  eventsRequest?.destroy();
  const request = http.get(`${PAGE}api/events`, { headers: uiAuth.headers }, response => {
    let buffer = "";
    response.on("data", chunk => {
      buffer += String(chunk);
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          try {
            handleServerEvent(JSON.parse(line.slice(5)));
          } catch {
            // A torn frame; the next one is whole.
          }
        }
      }
    });
    response.on("end", () => setTimeout(watchEvents, 3000));
  });
  request.on("error", () => setTimeout(watchEvents, 3000));
  eventsRequest = request;
}

function handleServerEvent(event) {
  if (event.type === "turn_started") {
    busyAgents.add(event.agentId);
    mobileSleep?.setActiveTurns(busyAgents.size);
  }
  if (event.type === "turn_finished" || event.type === "turn_failed" || event.type === "turn_interrupted") {
    busyAgents.delete(event.agentId);
    mobileSleep?.setActiveTurns(busyAgents.size);
  }
  // A consent asked for or a turn ended: the facts moved, and the badge and notices follow them.
  if (event.type === "approval_pending" || event.type === "turn_finished" || event.type === "turn_failed") readAgentFacts();
  if (event.type === "error" && /box stopped answering/i.test(String(event.message ?? ""))) {
    notify("The box stopped answering", String(event.message));
  }
}

// ── renderer memory guard ─────────────────────────────────────────────────────
// A window left open for days watched its renderer's physical footprint climb past
// 16 GB — nearly all of it parked in the macOS compressor — while RSS stayed under
// 300 MB, so anything looking at working set saw nothing. The accumulation traced to
// Chromium's own pools over long runs, not to the page, and the honest fix at this
// layer is a recycle: the page holds nothing of record (transcripts, the activity
// feed and settings all live in the server), so a reload is invisible to the work.
// The reload waits out a live turn, and forces through if the wait runs too long.

const MEMGUARD_LIMIT_MB = Number(process.env.LUMENBOX_MEMGUARD_MB || 2048);
/** Past twice the limit, a live turn no longer buys more waiting. */
const MEMGUARD_FORCE_AFTER_MS = 30 * 60_000;
const MEMGUARD_FILE = path.join(LOG_DIR, "memguard.log");
let memguardOverSince = 0;
let memguardReloading = false;

function appendGuardLog(text) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(MEMGUARD_FILE, `${new Date().toISOString()} ${text}\n`);
  } catch {}
}

function parseFootprintMb(text) {
  const match = text.match(/Physical footprint:\s+([\d.]+)\s*(B|K|M|G)\b/);
  if (!match) return null;
  const scale = { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[match[2]];
  return Math.round(Number(match[1]) * scale);
}

function checkRendererMemory() {
  const pid = mainWindow?.webContents.getOSProcessId?.();
  if (!pid) {
    memguardOverSince = 0;
    return;
  }
  execFile("/usr/bin/vmmap", ["--summary", String(pid)], { timeout: 30_000 }, (error, stdout) => {
    if (error) return; // the renderer went away mid-read; the next tick retries
    const mb = parseFootprintMb(String(stdout));
    if (mb === null) return;
    appendGuardLog(`check pid=${pid} footprint=${mb}MB limit=${MEMGUARD_LIMIT_MB}MB`);
    if (mb < MEMGUARD_LIMIT_MB) {
      memguardOverSince = 0;
      return;
    }
    if (memguardReloading) return;
    const overForMs = memguardOverSince ? Date.now() - memguardOverSince : 0;
    if (busyAgents.size > 0 && overForMs < MEMGUARD_FORCE_AFTER_MS) {
      if (!memguardOverSince) {
        memguardOverSince = Date.now();
        appendGuardLog(`over limit but a turn is live; deferring the reload`);
      }
      return;
    }
    memguardReloading = true;
    appendGuardLog(`reloading renderer (footprint ${mb}MB, over for ${Math.round(overForMs / 60000)}min)`);
    log(`renderer footprint ${mb}MB over ${MEMGUARD_LIMIT_MB}MB; reloading the page`);
    reloadPersonalPage();
    setTimeout(() => {
      memguardReloading = false;
      memguardOverSince = 0;
    }, 60_000);
  });
}

function startMemoryGuard() {
  // vmmap walks the whole region table, so a check costs seconds — fine at this cadence.
  setTimeout(checkRendererMemory, 2 * 60_000);
  setInterval(checkRendererMemory, 10 * 60_000);
}

/** Polls the page until the server answers, then calls back. */
function whenServerReady(callback, deadline = Date.now() + 60_000) {  const request = http.get(PAGE, { headers: uiAuth.headers }, response => {
    response.resume();
    if (response.statusCode && response.statusCode < 500) {
      callback();
      return;
    }
    retry();
  });
  request.setTimeout(5000, () => request.destroy());
  request.on("error", retry);
  function retry() {
    if (Date.now() > deadline) {
      log("server did not come up within a minute");
      health.failed();
      return;
    }
    setTimeout(() => whenServerReady(callback, deadline), 500);
  }
}

function createWindow() {
  if (mainWindow) {
    mainWindow.show();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 840,
    minWidth: 1120,
    minHeight: 720,
    // The page's own top bar is the title bar; the traffic lights inset into it.
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" } : {}),
    // No flash of the wrong theme while the page loads.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0a0e16" : "#f7f6f2",
    icon: path.join(REPO, "assets", "app-icon", "png", "lumenbox-256.png"),
    // The preload is the page's one way to the shell: its organisation connections (INV-1690).
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, "preload.cjs") },
  });
  mainWindow.setMenuBarVisibility(false);
  let loaded = false;
  mainWindow.webContents.on("did-navigate", (_event, url, status) => {
    loaded = url.startsWith("data:text/html") || (url.startsWith(PAGE) && status >= 200 && status < 400);
    if (!loaded) health.failed();
  });
  mainWindow.webContents.on("did-finish-load", () => {
    if (loaded) health.ready();
  });
  mainWindow.webContents.on("did-fail-load", (_event, code, _reason, _url, mainFrame) => {
    if (mainFrame && code !== -3) {
      loaded = false;
      health.failed();
    }
  });
  const personalOrigin = new URL(PAGE).origin;
  restrictClipboard(mainWindow.webContents.session, personalOrigin);
  attachPersonalAuth(
    mainWindow.webContents.session,
    personalOrigin,
    () => (shellMode === "personal" && personalStarted ? uiAuth.token : undefined),
    () => mainWindow?.webContents.id,
    health.traceSends
  );
  // The Manual link and any other off-origin link open in the system browser: not a bare
  // child window, and not in place of the app when a link has no target="_blank".
  const openOutside = url => shell.openExternal(url).catch(err => log(`could not open ${url}: ${err.message}`));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => windowOpenAction(url, new URL(PAGE).origin, openOutside));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (windowOpenAction(url, new URL(PAGE).origin, openOutside).action === "deny") event.preventDefault();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  loadShellPage();
}

/**
 * What the window shows (INV-1696): the personal page once the personal installation runs; before
 * that, the first-run page that asks what this machine is for; on an organisation node, the node's
 * page — there is no personal server to show.
 */
let shellMode = "personal";
let firstRunHtml = null;
function reloadPersonalPage() {
  if (!mainWindow) return;
  if (shellMode === "personal") {
    void mainWindow.loadURL(uiAuth.reloadUrl(mainWindow.webContents.getURL(), PAGE));
    return;
  }
  mainWindow.reload();
}

function loadShellPage() {
  if (!mainWindow) return;
  if (shellMode === "personal") { whenServerReady(() => mainWindow?.loadURL(uiAuth.bootstrapUrl(PAGE))); return; }
  firstRunPage().then(html => mainWindow?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}${shellMode === "node" ? "#node" : ""}`)).catch(err => {
    log(`first-run page: ${err.message}`);
    health.failed();
    dialog.showErrorBox("LumenBox could not start", err.message);
  });
}

/** The first-run page, in the system's language, rendered from the bundle by a child (the shell does not load TypeScript). */
function firstRunPage() {
  if (firstRunHtml) return Promise.resolve(firstRunHtml);
  const script = path.join(REPO, "src", "web", "first-run-page.ts");
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--experimental-transform-types", script, app.getPreferredSystemLanguages().join(",")], { cwd: REPO, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, maxBuffer: 4 * 1024 * 1024, timeout: 60_000 }, (error, stdout) => {
      if (error) { reject(new Error(`the first-run page did not render: ${error.message}`)); return; }
      firstRunHtml = String(stdout);
      resolve(firstRunHtml);
    });
  });
}

/**
 * Organisation connections (INV-1690, docs/95 §4): a list in the shell's own data directory and a
 * token per connection in the keychain — nothing under ~/.agentbox, nothing started locally.
 */
function startOrganisations(onConnectionsChanged) {
  const store = connectionStore({ file: path.join(app.getPath("userData"), "organisations.json"), keychain: systemKeychain() });
  const openOutside = url => shell.openExternal(url).catch(err => log(`could not open ${url}: ${err.message}`));
  installations = installationViews({ store, traceSends: health.traceSends, mainWindow: () => mainWindow, openOutside, signIn: measuredSignIn, log, onCounts: organisations => signals.organisationsRead(organisations),
    onSignedOut: id => void windows.signedOut(id),
    onOtherPerson: ({ expected, other }) => {
      const zh = app.getLocale().startsWith("zh"), options = { type: "info", message: zh ? `请用 ${expected} 的账号验证` : `Verify as ${expected}`,
        detail: zh ? `刚才登录的是 ${other}。这里仍以 ${expected} 的身份打开。` : `${other} signed in just now. This organisation is still open as ${expected}.` };
      void (mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options));
    } });
  const windows = organisationWindows({ signIn: measuredSignIn, store, views: installations, personalOrigin: new URL(PAGE).origin, parentWindow: () => mainWindow, openOutside, log, onConnectionsChanged });
  windows.handle(() => mainWindow?.webContents);
  installations.start();
  return { store, windows };
}

/** Which of the app's pages sent a bridge call: the first-run page, the personal page in the main window, or "" for anything else. */
function pageOf(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) return "";
  const url = event.senderFrame?.url ?? event.sender.getURL();
  if (url.startsWith("data:text/html")) return "first-run";
  try { return new URL(url).origin === new URL(PAGE).origin ? "personal" : ""; } catch { return ""; }
}

/**
 * What this machine is for (INV-1696, docs/96 §3), kept in userData/machine.json — the machine's,
 * not under ~/.agentbox, which an organisation node does not have. Answers the bridge's three
 * calls: `get` for the first-run page and the personal page, `choose` for the first-run page only,
 * `change` for the personal page only.
 */
function startMachineUse() {
  const store = machineUseStore({ file: path.join(app.getPath("userData"), "machine.json") });
  node = organisationNode({
    file: path.join(app.getPath("userData"), "node.json"),
    keychain: systemKeychain(process.platform, NODE_KEYCHAIN_SERVICE),
    signIn: address => measuredSignIn(address, { parent: mainWindow, openOutside: url => shell.openExternal(url).catch(err => log(`could not open ${url}: ${err.message}`)) }),
    startNode: startNodeProcess,
    log,
  });
  let organisations = null;
  const calls = machineUseCalls({
    store,
    organisations: {
      count: () => organisations.store.list().length,
      ids: () => organisations.store.list().map(c => c.id),
      disconnect: id => organisations.windows.disconnect(id),
    },
    node,
    started: use => startUse(use),
    log,
  });
  organisations = startOrganisations(() => calls.connectionsChanged());
  const reply = (pages, fn) => async (event, ...args) => {
    if (!pages.includes(pageOf(event))) return { error: "refused" };
    try { return await fn(...args); }
    catch (error) {
      if (error instanceof MachineUseRefused || error instanceof NodeRefused || error instanceof JoinRefused) return { error: error.code };
      log(`machine use: ${error.message}`);
      return { error: "failed" };
    }
  };
  ipcMain.handle("machine:get", reply(["first-run", "personal"], () => calls.get()));
  ipcMain.handle("machine:choose", reply(["first-run"], (use, details) => calls.choose(String(use), details && typeof details === "object" ? { address: String(details.address ?? ""), name: String(details.name ?? "") } : {})));
  ipcMain.handle("machine:change", reply(["personal"], to => calls.change(String(to))));
  return startupUse({ store, agentboxHome: agentboxHome(), connections: organisations.store.list().length });
}

/**
 * An organisation node (INV-1697): `agentbox node run` with the node credential in its environment
 * and a state directory of its own (userData/node) — never ~/.agentbox, which a node does not have.
 * The address its boxes listen on comes from AGENTBOX_NODE_ADVERTISE (a network the node and the
 * organisation's server share), loopback otherwise. AGENTBOX_NODE_SCREEN=1 opens this Mac's own screen
 * to the computer tool (`--screen`, INV-1707): set at the machine, never from the organisation.
 * Its output goes to node.log beside server.log.
 */
let node = null;
let nodeChild = null;
function startNodeProcess({ origin, name, credential, onExit }) {
  if (nodeChild) return;
  const home = path.join(app.getPath("userData"), "node");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const args = ["--experimental-transform-types", path.join(REPO, "src", "cli.ts"), "node", "run", "--control", origin, "--name", name, ...(process.env.AGENTBOX_NODE_ADVERTISE ? ["--advertise", process.env.AGENTBOX_NODE_ADVERTISE] : []), ...(process.env.AGENTBOX_NODE_SCREEN === "1" ? ["--screen"] : [])];
  const { AGENTBOX_HOME: _personal, ...inherited } = process.env;
  nodeChild = spawn(process.execPath, args, { cwd: REPO, env: withToolPath({ ...inherited, ELECTRON_RUN_AS_NODE: "1", AGENTBOX_HOME: home, AGENTBOX_NODE_CREDENTIAL: credential }), stdio: ["ignore", "pipe", "pipe"] });
  const NODE_LOG = path.join(LOG_DIR, "node.log");
  const remember = chunk => { try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(NODE_LOG, String(chunk)); } catch {} };
  nodeChild.stdout.on("data", remember);
  nodeChild.stderr.on("data", remember);
  nodeChild.on("exit", code => {
    nodeChild = null;
    log(`organisation node: exited (${code})`);
    onExit(code);
    loadShellPage();
    // A node that crashed comes back, as the personal server does; a revoked one (exit 3) does not, and resume() checks the record.
    if (!quitting && code !== NODE_REVOKED_EXIT) setTimeout(() => node.resume().catch(err => log(`organisation node: ${err.message}`)), 5_000);
  });
}

/** Starts what a use runs: the personal installation, or (an organisation node) nothing local but its page. */
function startUse(use) {
  if (runsPersonalInstallation(use)) {
    shellMode = "personal";
    startPersonal();
  } else {
    shellMode = "node";
  }
  loadShellPage();
}

function buildTrayMenu() {
  const loginSettings = app.getLoginItemSettings();
  return Menu.buildFromTemplate([
    { label: "Open LumenBox", click: () => createWindow() },
    { label: "Open in browser", enabled: personalStarted, click: () => { void shell.openExternal(uiAuth.bootstrapUrl(PAGE)); } },
    // Launch-at-login is set in Settings and applied here from config.json: one writer for
    // the file (the server), one applier for the OS (this process).
    {
      label: `Launch at login: ${loginSettings.openAtLogin ? "on" : "off"} (change in Settings)`,
      enabled: false,
    },
    { label: `Supervision: ${supervisionChild ? "running" : "not running"}`, enabled: false },
    {
      label: "Restart server",
      click: () => {
        // Kill and let the exit handler bring it back; the reload rides on ready.
        crashRestarts = -1; // the deliberate kill is not a crash
        serverChild?.kill();
      },
    },
    { type: "separator" },
    { label: "Quit — keeps the box running", click: () => app.quit() },
  ]);
}

function updateTrayMenu() {
  if (tray) {
    tray.setContextMenu(buildTrayMenu());
  }
}

function createTray() {
  const image = nativeImage.createFromPath(
    path.join(REPO, "assets", "app-icon", "tray", "trayTemplate.png")
  );
  if (process.platform === "darwin") image.setTemplateImage(true);
  tray = new Tray(image);
  tray.setToolTip("LumenBox");
  tray.setContextMenu(buildTrayMenu());
  tray.on("click", () => createWindow());
}

// One shell, one server: a second launch focuses the first window instead of racing
// for the same port.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    createWindow();
    mainWindow?.focus();
  });

  app.setName("LumenBox");
  health = require("./release-health.cjs").startHealth(app, process.env, process);
  const journey = pageJourneys(health.journey);
  ipcMain.on("journey", (event, ...args) => {
    if (pageOf(event) === "personal" && event.senderFrame === event.sender.mainFrame) journey(...args);
  });

  app.whenReady().then(() => {
    if (health.safeMode) {
      const zh = app.getLocale().startsWith("zh");
      const choice = dialog.showMessageBoxSync({
        type: "warning",
        message: zh ? "连续两次启动未完成" : "Two launches did not finish",
        detail: zh ? "安全模式会暂时关闭硬件加速。成功打开后，下次将正常启动。" :
          "Safe mode disables hardware acceleration for this launch. Once the window loads, the next launch will be normal.",
        buttons: zh ? ["以安全模式打开", "退出"] : ["Open in safe mode", "Quit"],
        cancelId: 1,
      });
      if (choice !== 0) return app.quit();
    }
    // The BrowserWindow icon option is Windows/Linux only; on macOS the Dock icon
    // comes from the app bundle — which, unpackaged, is Electron's own. Set it at
    // runtime so the mark from the brand sheet shows in every mode. (The name beside
    // the menus still says Electron until the app is packaged; that is a bundle
    // property no runtime call can change.)
    if (process.platform === "darwin" && app.dock) {
      app.dock.setIcon(
        nativeImage.createFromPath(
          path.join(REPO, "assets", "app-icon", "png", "lumenbox-512.png")
        )
      );
    }
    createTray();
    const start = startMachineUse();
    if (start.wizard) {
      // A first run: nothing is created until the person says what this machine is for (INV-1696).
      log("first run: asking what this machine is for");
      shellMode = "first-run";
    } else if (runsPersonalInstallation(start.use)) {
      startPersonal();
    } else {
      shellMode = "node";
      node.resume().catch(err => log(`organisation node: ${err.message}`));
    }
    createWindow();
  });

  // The window closing is not the app ending: the tray keeps the agents reachable,
  // which is the point of a shell over a page.
  app.on("window-all-closed", () => {});
  app.on("activate", () => createWindow());
  app.on("before-quit", () => {
    quitting = true;
    void mobileSleep?.dispose();
    serverChild?.kill();
    supervisionChild?.kill();
    nodeChild?.kill();
    thisComputer.daemon.stop(); // the native environment goes with the app (INV-2393)
  });
}

/** The personal installation: its server, its supervision, and what watches them. */
let personalStarted = false;
let mobileSleep = null;
function startPersonal() {
  if (personalStarted) return;
  personalStarted = true;
  mobileSleep = createMobileSleepGuard({
    powerSaveBlocker,
    powerMonitor,
    log,
    onSuspendNotice: ({ at, reason }) => {
      fetch(`http://127.0.0.1:${PORT}/api/mobile-relay/sleeping`, {
        method: "POST",
        headers: { ...uiAuth.headers, "content-type": "application/json" },
        body: JSON.stringify({ at, reason }),
      }).catch(() => {});
    },
  });
  updateTrayMenu();
  applyStartupItemSettings();
  startServer();
  startMemoryGuard();
  setInterval(readAgentFacts, 10_000); setTimeout(readAgentFacts, 4_000);
  // A laptop that slept comes back with chat sockets that still claim to be connected and
  // a Docker engine that is still waking. Ask the server to sweep the vendors now rather
  // than at the next ten-minute tick — the box watch recovers on its own within a minute.
  powerMonitor.on("resume", () => {
    log("system resumed; asking the server to sweep the chat channels");
    setTimeout(() => {
      fetch(`http://127.0.0.1:${PORT}/api/channels/sweep`, { method: "POST", headers: uiAuth.headers }).then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      }).catch(error => {
        log(`sweep after resume failed: ${error.message}`);
      });
    }, 8_000);
  });
  whenServerReady(() => { watchEvents(); startSupervision(); thisComputer.handle(); void thisComputer.daemon.sync(); });
}

// ── this computer (本机) ─────────────────────────────────────────────────────────
// The native-environment daemon, looked after while agents may use this computer, and the folder
// picker that is the only way into the list of connected folders (INV-2393, this-computer.cjs).

/** The personal server, called as this app: the UI token and the shell token no page holds. */
async function asShell(method, route, body) {
  const response = await fetch(`http://127.0.0.1:${PORT}${route}`, {
    method,
    headers: { ...uiAuth.headers, "x-lumenbox-shell": SHELL_TOKEN, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const reply = await response.json().catch(() => ({}));
  return response.ok ? reply : { error: reply.code || `http-${response.status}`, message: reply.error };
}

/** The system's name for this computer ("Chris的MacBook Pro"), read once. */
let computerNameValue = null;
function computerName() {
  if (computerNameValue !== null) return computerNameValue;
  computerNameValue = os.hostname().replace(/\.local$/, "");
  if (process.platform === "darwin") execFile("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 5_000 }, (error, stdout) => { if (!error && String(stdout).trim()) computerNameValue = String(stdout).trim(); });
  return computerNameValue;
}

const THIS_COMPUTER_LOG = path.join(LOG_DIR, "this-computer.log");
const thisComputer = (() => {
  const daemon = thisComputerDaemon({
    call: (method, route, body) => asShell(method, route, body).catch(error => ({ error: "unreachable", message: error.message })),
    spawn,
    execPath: process.execPath,
    computerName,
    log,
    output: text => { try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(THIS_COMPUTER_LOG, text); } catch {} },
  });
  const pickFolder = async ({ message, button }) => {
    const options = { message, buttonLabel: button || undefined, properties: ["openDirectory", "createDirectory"] };
    const picked = await (mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options));
    return picked.canceled || picked.filePaths.length === 0 ? undefined : picked.filePaths[0];
  };
  const calls = thisComputerCalls({ call: (method, route, body) => asShell(method, route, body).catch(() => ({ error: "unreachable" })), pickFolder, daemon });
  let handled = false;
  return {
    daemon,
    /** The page's bridge (preload `lumenboxShell.thisComputer`), answered only for the personal page in the main window. */
    handle() {
      if (handled) return;
      handled = true;
      const reply = fn => async (event, ...args) => (pageOf(event) === "personal" ? fn(...args) : { error: "refused" });
      ipcMain.handle("this-computer:get", reply(() => calls.get()));
      ipcMain.handle("this-computer:connect", reply((agentId, labels) => calls.connect(String(agentId ?? ""), labels && typeof labels === "object" ? labels : {})));
      ipcMain.handle("this-computer:mode", reply((grantId, mode) => calls.setMode(grantId, mode)));
      ipcMain.handle("this-computer:disconnect", reply(grantId => calls.disconnect(grantId)));
      ipcMain.handle("this-computer:enabled", reply(enabled => calls.setEnabled(enabled === true)));
      ipcMain.handle("this-computer:run-without-asking", reply((grantId, on) => calls.runWithoutAsking(grantId, on === true)));
      ipcMain.handle("this-computer:hosts", reply(hosts => calls.setHosts(Array.isArray(hosts) ? hosts : [])));
    },
  };
})();
