/**
 * Switching installations inside the main window (INV-1691, docs/95 §4: "both at once, in one
 * window").
 *
 * The personal page owns the window and draws the first level: a column at its left edge. An
 * organisation, once selected, is shown in a view laid over everything to the right of that column:
 * a WebContentsView of its own, in its own in-memory session (nothing of it reaches the disk), with
 * the session cookie from the keychain set in that session only, no preload (the organisation's
 * page gets no bridge to the shell), and every request to an origin other than the organisation's
 * cancelled. So the organisation's sidebar, boxes, agents, Tasks and Settings are the organisation's
 * own page, served by its server; the personal page underneath never receives a byte of it.
 * Selecting the personal installation hides the views; a view stays loaded while the window does,
 * so switching back is instant.
 *
 * Signing out inside an organisation's page (next-account-ui.ts) ends the connection as well. The page
 * cannot ask the shell for anything, and need not: the organisation's server takes the session cookie out of
 * that view, which no script of the page can do, and the shell sees it go. So the one thing an
 * organisation can have the shell forget is itself.
 *
 * The counts beside each organisation are read here, by the shell, with the token
 * (installations.cjs readCounts) and handed to the personal page as numbers.
 */
const { WebContentsView, session: electronSession } = require("electron");
const { randomBytes } = require("node:crypto");
const { restrictClipboard } = require("./clipboard-permissions.cjs");
const { windowOpenAction } = require("./external-links.cjs");
const { JoinRefused, SESSION_COOKIE, signInAgain, signInPathOf } = require("./organisations.cjs");
const { PERSONAL, allowedRequest, installationList, readCounts, signedOutBy } = require("./installations.cjs");

/**
 * How often an organisation's counts are read while the app runs. They also feed the dock badge
 * and the organisation notices (INV-1709), so this is how late such a notice can be: up to 20 s.
 * Pushed counts would mean the shell holding each organisation's event stream open with its
 * token, for every organisation, all the time the app runs — a second, long-lived token path
 * next to the two reads the page itself makes. A person learns in 20 s what an organisation owes
 * them; that is a lag a notice can carry, and polling keeps one way of reading an organisation.
 */
const COUNT_EVERY_MS = 20_000;

/** The personal page's first-level column, in CSS pixels (installations-ui.ts), until the page measures it. */
const RAIL_CSS_PX = 76;

/**
 * `onCounts(organisations)` hears every finished count read: the organisation entries of the
 * first level (ids, names, numbers — installations.cjs installationList), never a token.
 */
function installationViews({ store, traceSends, mainWindow, openOutside, signIn, log, onCounts = () => {}, onOtherPerson = () => {}, onSignedOut = () => {} }) {
  /** connection id → { view, origin } for the window they were made in. */
  const views = new Map();
  const counts = new Map();
  let attachedTo = null;
  let selected = PERSONAL;
  /** The width of the page's first-level column, in CSS pixels, as the page measured it. */
  let railWidth = RAIL_CSS_PX;

  function dropAll() {
    for (const { view } of views.values()) { try { view.webContents.close(); } catch {} }
    views.clear();
    selected = PERSONAL;
    attachedTo = null;
  }

  /** The window the views live in; a new main window (closed and reopened) starts with none. */
  function windowNow() {
    const win = mainWindow();
    if (!win || win.isDestroyed()) { if (attachedTo) dropAll(); return null; }
    if (win !== attachedTo) {
      if (attachedTo) dropAll();
      attachedTo = win;
      win.on("resize", layout);
      win.on("closed", () => { if (attachedTo === win) dropAll(); });
      win.webContents.on("zoom-changed", () => setImmediate(layout));
    }
    return win;
  }

  function layout() {
    const win = attachedTo;
    if (!win || win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    const x = Math.min(Math.round(railWidth * win.webContents.getZoomFactor()), width);
    for (const [id, entry] of views) {
      entry.view.setBounds({ x, y: 0, width: Math.max(0, width - x), height });
      entry.view.setVisible(id === selected);
    }
  }

  async function viewFor(win, record) {
    const existing = views.get(record.id);
    if (existing) return existing;
    const token = await store.token(record.id);
    if (!token) throw new JoinRefused("no-token");
    const ses = electronSession.fromPartition(`org-${randomBytes(8).toString("hex")}`, { cache: false });
    restrictClipboard(ses, record.origin);
    ses.webRequest.onBeforeRequest((details, callback) => {
      const ok = allowedRequest(details.url, record.origin);
      if (!ok) log(`installations: ${record.id} asked for another origin; cancelled`);
      callback({ cancel: !ok });
    });
    const keepSession = value => ses.cookies.set({ url: record.origin, name: SESSION_COOKIE, value, path: "/", httpOnly: true, secure: record.origin.startsWith("https:"), sameSite: "lax" });
    await keepSession(token);
    ses.cookies.on("changed", (_event, cookie, cause, removed) => { if (signedOutBy(cookie, cause, removed)) onSignedOut(record.id); });
    const view = new WebContentsView({ webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true } });
    if (traceSends && record.origin.startsWith("https:")) {
      const trace = require("./ui-auth.cjs").sendHeaders(record.origin, true, ses.webRequest);
      ses.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        if (details.webContentsId === view.webContents.id) trace(details, headers);
        callback({ requestHeaders: headers });
      });
    }
    view.webContents.setUserAgent(`${view.webContents.getUserAgent()} LumenBoxOrgView/1 LumenBoxLeave/1`);
    view.webContents.setWindowOpenHandler(({ url }) => windowOpenAction(url, record.origin, openOutside));
    // Signing in again (connecting a phone asks for a recent sign-in): in the sign-in window, then back to what asked.
    let signingIn = false;
    const again = async path => {
      if (signingIn) return;
      signingIn = true;
      try {
        const done = await signInAgain({ store, record, path, signIn: address => signIn(address, { parent: win, openOutside }) });
        if (done?.other) onOtherPerson({ expected: record.person || record.identity, other: done.other });
        if (!done?.token || view.webContents.isDestroyed()) return;
        await keepSession(done.token);
        await view.webContents.loadURL(record.origin + done.back);
      } catch (error) { log(`installations: ${record.id} did not sign in again: ${error.message}`); }
      finally { signingIn = false; }
    };
    view.webContents.on("will-navigate", (event, url) => {
      const path = signInPathOf(url, record.origin);
      if (path === undefined) return;
      event.preventDefault();
      void again(path);
    });
    view.webContents.on("will-navigate", (event, url) => { if (windowOpenAction(url, record.origin, openOutside).action === "deny") event.preventDefault(); });
    view.webContents.on("destroyed", () => { ses.clearStorageData().catch(() => {}); });
    view.setVisible(false);
    win.contentView.addChildView(view);
    const entry = { view, origin: record.origin };
    views.set(record.id, entry);
    view.webContents.loadURL(`${record.origin}/`).catch(error => log(`installations: ${record.id} did not load: ${error.message}`));
    return entry;
  }

  /**
   * Shows one installation: `personal`, or a connection id. `rail` is the page's first-level
   * column width; the organisation's view covers the rest of the window.
   */
  async function select(id, rail) {
    const win = windowNow();
    if (!win) return { error: "failed" };
    if (Number.isFinite(rail)) railWidth = Math.max(0, Math.min(240, Number(rail)));
    if (id === PERSONAL) { selected = PERSONAL; layout(); win.webContents.focus(); return { selected }; }
    const record = store.get(String(id));
    if (!record) throw new JoinRefused("no-token");
    const entry = await viewFor(win, record);
    selected = record.id;
    layout();
    entry.view.webContents.focus();
    return { selected };
  }

  /**
   * Shows an organisation the shell chose — a notice was clicked (INV-1709) — and has the page's
   * column redraw to mark it, once the page is there to draw: a window just reopened is still loading.
   */
  async function show(id) {
    const answer = await select(String(id));
    await redraw();
    return answer;
  }

  /** Has the page's column read the installations again, and mark the one shown. */
  async function redraw() {
    const win = attachedTo;
    if (!win || win.isDestroyed()) return;
    const read = () => win.webContents.executeJavaScript("window.installRail && window.installRail.refresh()").catch(() => {});
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", read); else await read();
  }

  /** Forgets one organisation's view and counts (on disconnect). */
  function close(id) {
    const entry = views.get(id);
    if (entry) {
      try { attachedTo?.contentView.removeChildView(entry.view); } catch {}
      try { entry.view.webContents.close(); } catch {}
      views.delete(id);
    }
    counts.delete(id);
    if (selected === id) { selected = PERSONAL; layout(); if (attachedTo && !attachedTo.isDestroyed()) attachedTo.webContents.focus(); }
    onCounts(organisations());
  }

  /** Reads every organisation's counts, one connection at a time; a failed read leaves the count unknown. */
  async function refreshCounts() {
    for (const record of store.list()) {
      const token = await store.token(record.id).catch(() => undefined);
      counts.set(record.id, token ? await readCounts(record.origin, token) : { reachable: false });
    }
    onCounts(organisations());
  }

  /** The organisations as the first level lists them, with what was last read of each. */
  function organisations() {
    return installationList(store.list(), counts, selected).filter(entry => entry.kind === "organisation");
  }

  function list() {
    windowNow();
    return { installations: installationList(store.list(), counts, selected) };
  }

  let timer = null;
  function start() {
    refreshCounts().catch(() => {});
    timer = setInterval(() => refreshCounts().catch(() => {}), COUNT_EVERY_MS);
    timer.unref?.();
  }

  return { select, show, redraw, close, list, organisations, refreshCounts, start, views, get selected() { return selected; } };
}

module.exports = { installationViews };
