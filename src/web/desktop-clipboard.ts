import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { BoxClient } from "../box/client.ts";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import { isDisplayIndex } from "../protocol/index.ts";
import { apiError } from "./api-error.ts";
import { withReopenNotice, type ReopenWords } from "./desktop-streams.ts";

// The clipboard, both directions. A VNC canvas is not a text field: without
// this, anything the user wants in the box has to be retyped by hand, and
// anything an agent leaves on the clipboard is stuck there.
export async function desktopClipboard(client: BoxClient | undefined, display: number, body: Record<string, unknown>) {
  if (!client) return { status: 503, body: apiError("box-unavailable") };
  try {
    // Text present means write, absent means read: one route, because the two
    // are the same operation from the page's point of view.
    const result = typeof body.text === "string"
      ? await client.writeClipboard(body.text, display, body.paste === true ? true : undefined)
      : await client.readClipboard(display, body.after === "ctrl+c" ? body.after : undefined);
    return { status: 200, body: result };
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}

export function desktopClipboardMatch(upstream: string) {
  return /^\/vnc(?:-ro)?\/(\d+)\/clipboard(?:\?|$)/.exec(upstream);
}

export async function desktopClipboardRoute(
  upstream: string, url: URL, client: () => BoxClient | undefined, readJson: () => Promise<Record<string, unknown>>
) {
  const clipboard = desktopClipboardMatch(upstream);
  if (!clipboard) return;
  // HTTP uses the page's live session and scope; a one-use ticket only opens the socket.
  if (upstream.startsWith("/vnc-ro/") || url.searchParams.get("mode") === "view") {
    return { status: 403, body: apiError("desktop-control-refused") };
  }
  const display = Number(clipboard[1]);
  if (!isDisplayIndex(display)) return { status: 404, body: apiError("desktop-path-unknown", { path: url.pathname }) };
  return desktopClipboard(client(), display, await readJson());
}

/** What the desktop page says when its stream ends (desktop-streams.ts), in the reader's language. */
const desktopClosedWords = (locale: Locale): ReopenWords => ({
  closed: tr("page.desktop.closed", locale), idle: tr("page.desktop.idle", locale), revoked: tr("page.desktop.revoked", locale),
  reconnecting: tr("page.desktop.reconnecting", locale), still: tr("page.desktop.still-closed", locale), reopen: tr("page.desktop.reopen", locale),
});

export function sendDesktopPage(
  response: IncomingMessage, res: ServerResponse, status: number, headers: IncomingHttpHeaders,
  canDrive: boolean, ticketsRequired: () => boolean, localeOf: () => Locale,
): void {
  const chunks: Buffer[] = [];
  response.on("data", (chunk: Buffer) => chunks.push(chunk));
  response.on("end", () => {
    const locale = localeOf();
    let html = Buffer.concat(chunks).toString("utf8");
    if (canDrive) html = withDesktopClipboard(html, locale);
    // The notice explains when a stream ends: a spent ticket cannot reopen it (desktop-streams.ts).
    if (ticketsRequired()) html = withReopenNotice(html, desktopClosedWords(locale));
    const body = Buffer.from(html, "utf8");
    const { "content-length": _length, "content-encoding": _encoding, "transfer-encoding": _transfer, ...rest } = headers;
    res.writeHead(status, { ...rest, "content-length": body.length });
    res.end(body);
  });
}

export function withDesktopClipboard(html: string, locale: Locale): string {
  const at = html.lastIndexOf("</body>");
  if (at < 0) return html;
  const words = JSON.stringify({
    paste: tr("page.desktop.clipboard-paste", locale),
    copy: tr("page.desktop.clipboard-copy", locale),
    failed: tr("page.desktop.clipboard-failed", locale),
    update: tr("page.desktop.clipboard-update", locale),
    sandbox: tr("page.desktop.clipboard-sandbox", locale),
    dismiss: tr("page.desktop.clipboard-dismiss", locale),
  }).replace(/</g, "\\u003c");
  return html.slice(0, at) + `<script>(function(words){
    var path = location.pathname.replace(/(?:\\/vnc\\.html|\\/)$/, "") + "/clipboard";
    var last, revision = 0, toastTimer;
    var status = document.createElement("div");
    status.setAttribute("role", "status");
    status.hidden = true;
    status.style.cssText = "position:fixed;bottom:60px;right:10px;z-index:1000;padding:8px;border-radius:6px;background:#222;color:white;font:14px sans-serif";
    document.body.appendChild(status);
    function toast(message) {
      status.textContent = message;
      status.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { status.hidden = true; }, 3500);
    }
    function failed() { toast(words.failed); }
    function request(body) {
      return fetch(path, {method:"POST", referrerPolicy:"no-referrer",
        headers:{"content-type":"application/json"}, body:JSON.stringify(body)}).then(function (res) {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      });
    }
    var seeded = request({}).then(function (got) { if (last === undefined) last = got.text; }, function () {});
    function shouldCopy(text, attempt, force) {
      if (attempt !== revision) return false;
      if (force) return !!text;
      if (last === undefined) { last = text; return false; }
      return !!text && text !== last;
    }
    function copy(clipboard, { force = false, gesture = false, delay, after } = {}) {
      if (!clipboard) return;
      var attempt = ++revision;
      var reading = seeded.then(function () { return delay; }).then(function () { return request({after:after}); });
      function remember(got) {
        if (attempt === revision) last = got.text;
      }
      function writeText() {
        return reading.then(function (got) {
          if (!shouldCopy(got.text, attempt, force)) return;
          return clipboard.writeText(got.text).then(function () { remember(got); });
        });
      }
      if (gesture && clipboard.write && typeof ClipboardItem === "function") {
        var content = reading.then(function (got) {
          if (!shouldCopy(got.text, attempt, force)) throw new Error("No text");
          return new Blob([got.text], {type:"text/plain"});
        });
        content.catch(function () {});
        try {
          clipboard.write([new ClipboardItem({"text/plain":content})]).then(function () {
            return reading.then(remember);
          }, writeText).catch(function () {});
          return;
        } catch (error) {}
      }
      writeText().catch(function () {});
    }
    function paste(text) {
      if (!text) return;
      ++revision;
      pasting++;
      request({text:text, paste:true}).then(function (got) {
        pasting--;
        last = text;
        if (got.pasted !== true) toast(words.update);
      }, function () { pasting--; failed(); });
    }
    window.addEventListener("keydown", function (event) {
      lastInput = Date.now();
      if (event.altKey || (!event.ctrlKey && !event.metaKey)) return;
      var key = event.key.toLowerCase();
      if (key === "v" || (key === "c" && event.metaKey)) event.stopImmediatePropagation();
      if (key === "c" && event.metaKey && navigator.clipboard?.write && typeof ClipboardItem === "function") {
        copy(navigator.clipboard, { gesture: true, delay: new Promise(function (resolve) { setTimeout(resolve, 300); }) });
      } else if (key === "c" && event.ctrlKey && !event.shiftKey && !event.metaKey) {
        scheduleCopy("ctrl+c");
      } else if (key === "c" || (key === "insert" && event.ctrlKey && !event.shiftKey && !event.metaKey)) scheduleCopy();
    }, true);
    document.addEventListener("paste", function (event) {
      var text = event.clipboardData && event.clipboardData.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      paste(text);
    }, true);
    var copyTimer, blurClipboard;
    function scheduleCopy(after) {
      clearTimeout(copyTimer);
      blurClipboard = undefined;
      copyTimer = setTimeout(function () {
        copyTimer = undefined;
        copy(document.hasFocus() ? navigator.clipboard : blurClipboard, { after: after });
      }, 300);
    }
    window.addEventListener("blur", function () {
      if (copyTimer === undefined) return;
      blurClipboard = navigator.clipboard;
      try { if (window.parent !== window) blurClipboard = window.parent.navigator.clipboard; } catch (error) {}
    });
    var offered, offerBar, offerLabel, lastInput = 0, pasting = 0;
    function offerToCopy(text) {
      offered = text;
      if (!offerBar) {
        offerBar = document.createElement("div");
        offerBar.setAttribute("role", "status");
        offerBar.style.cssText = "position:fixed;bottom:10px;left:10px;z-index:1000;max-width:60vw;padding:8px;border-radius:6px;background:#222;color:white;font:14px sans-serif;display:flex;gap:8px;align-items:center";
        offerLabel = document.createElement("span");
        offerLabel.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        var control = document.createElement("button");
        control.type = "button"; control.textContent = words.copy;
        control.style.cssText = "padding:4px 10px;white-space:nowrap";
        control.onclick = function () {
          var text = offered;
          if (!text || !navigator.clipboard) return;
          navigator.clipboard.writeText(text).then(function () {
            last = text; offered = undefined; offerBar.hidden = true;
          }, failed);
        };
        var dismiss = document.createElement("button");
        dismiss.type = "button"; dismiss.textContent = "\u00d7"; dismiss.setAttribute("aria-label", words.dismiss);
        dismiss.style.cssText = "padding:4px 8px";
        dismiss.onclick = function () { if (offered !== undefined) last = offered; offered = undefined; offerBar.hidden = true; };
        offerBar.appendChild(offerLabel); offerBar.appendChild(control); offerBar.appendChild(dismiss);
        document.body.appendChild(offerBar);
      }
      offerLabel.textContent = words.sandbox + ": " + (text.length > 40 ? text.slice(0, 40) + "\u2026" : text);
      offerBar.hidden = false;
    }
    // A change the person just made in the desktop — a click or a key within the last few seconds —
    // is a copy they mean, and reaches this machine without a gesture. Anything else, an agent or a
    // page inside the sandbox included, waits for the click on that line: otherwise a page could put
    // a command on the host clipboard while the person believes it is what they copied.
    function toHost(text) {
      if (!text) return;
      if (last === undefined) { last = text; return; } // the opening read reports what is there; it is never exported
      if (text === last || text === offered || pasting > 0) return;
      if (Date.now() - lastInput > 5000) { offerToCopy(text); return; }
      if (!navigator.clipboard || !navigator.clipboard.writeText) { offerToCopy(text); return; }
      navigator.clipboard.writeText(text).then(function () {
        last = text; offered = undefined; if (offerBar) offerBar.hidden = true;
      }, function () { offerToCopy(text); });
    }
    function watchBox() {
      if (document.visibilityState !== "visible") return;
      // Only while the stream is up: the socket holds the display, and a page that keeps polling
      // after it closed would keep a desktop it no longer shows from going idle.
      if (document.documentElement && document.documentElement.classList && !document.documentElement.classList.contains("noVNC_connected")) return;
      request({}).then(function (got) { toHost(got.text); }, function () {});
    }
    setInterval(watchBox, 1500);
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") watchBox(); }, true);
    window.addEventListener("pointerdown", function (event) {
      // A click on the offer line is an answer to it, not work in the desktop.
      if (offerBar && typeof offerBar.contains === "function" && event.target && offerBar.contains(event.target)) return;
      lastInput = Date.now();
    }, true);
    if (matchMedia("(pointer: coarse)").matches && navigator.clipboard) {
      var panel = document.createElement("div");
      panel.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:1000;display:flex;gap:6px;opacity:.85";
      function button(label, action) {
        var control = document.createElement("button");
        control.type = "button"; control.textContent = label; control.onclick = action;
        control.style.cssText = "min-height:44px;padding:0 12px;border:1px solid #777;border-radius:6px;background:#222;color:white;font:14px sans-serif";
        panel.appendChild(control);
      }
      button(words.paste, function () { navigator.clipboard.readText().then(paste, failed); });
      button(words.copy, function () { copy(navigator.clipboard, { force: true, gesture: true }); });
      document.body.appendChild(panel);
    }
  })(${words});</script>` + html.slice(at);
}
