import type { BoxClient } from "../box/client.ts";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import { apiError } from "./api-error.ts";

export async function desktopClipboard(client: BoxClient | undefined, display: number, body: Record<string, unknown>) {
  if (!client) return { status: 503, body: apiError("box-unavailable") };
  try {
    const result = typeof body.text === "string"
      ? await client.writeClipboard(body.text, display, body.paste === true ? true : undefined)
      : await client.readClipboard(display);
    return { status: 200, body: result };
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}

export function withDesktopClipboard(html: string, locale: Locale): string {
  const at = html.lastIndexOf("</body>");
  if (at < 0) return html;
  const words = JSON.stringify({
    paste: tr("page.desktop.clipboard-paste", locale),
    copy: tr("page.desktop.clipboard-copy", locale),
    failed: tr("page.desktop.clipboard-failed", locale),
  }).replace(/</g, "\\u003c");
  return html.slice(0, at) + `<script>(function(words){
    var path = location.pathname.replace(/(?:\\/vnc\\.html|\\/)$/, "") + "/clipboard";
    var last, revision = 0, toastTimer;
    var status = document.createElement("div");
    status.setAttribute("role", "status");
    status.hidden = true;
    status.style.cssText = "position:fixed;bottom:60px;right:10px;z-index:1000;padding:8px;border-radius:6px;background:#222;color:white;font:14px sans-serif";
    document.body.appendChild(status);
    function failed() {
      status.textContent = words.failed;
      status.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { status.hidden = true; }, 3500);
    }
    function request(body) {
      return fetch(path, {method:"POST", referrerPolicy:"no-referrer",
        headers:{"content-type":"application/json"}, body:JSON.stringify(body)}).then(function (res) {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      });
    }
    request({}).then(function (got) { if (revision === 0) last = got.text; }, function () {});
    function copy(clipboard, changedOnly, gesture) {
      if (!clipboard) return;
      var attempt = ++revision;
      var reading = request({});
      if (gesture && clipboard.write && typeof ClipboardItem === "function") {
        var content = reading.then(function (got) {
          if (!got.text || attempt !== revision) throw new Error("No text");
          return new Blob([got.text], {type:"text/plain"});
        });
        clipboard.write([new ClipboardItem({"text/plain":content})]).then(function () {
          return reading.then(function (got) { if (attempt === revision) last = got.text; });
        }).catch(function () {});
        return;
      }
      reading.then(function (got) {
        if (attempt !== revision || !got.text || (changedOnly && (last === undefined || last === got.text))) return;
        return clipboard.writeText(got.text).then(function () { if (attempt === revision) last = got.text; });
      }).catch(function () {});
    }
    function paste(text) {
      if (!text) return;
      ++revision;
      request({text:text, paste:true}).then(function () { last = text; }, failed);
    }
    window.addEventListener("keydown", function (event) {
      if (event.altKey || (!event.ctrlKey && !event.metaKey)) return;
      var key = event.key.toLowerCase();
      if (key === "v" || (key === "c" && event.metaKey)) event.stopImmediatePropagation();
      if (key !== "c") return;
      if (event.metaKey) copy(navigator.clipboard, false, true);
      else setTimeout(function () { copy(navigator.clipboard, false); }, 300);
    }, true);
    document.addEventListener("paste", function (event) {
      var text = event.clipboardData && event.clipboardData.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      paste(text);
    }, true);
    window.addEventListener("blur", function () {
      var clipboard = navigator.clipboard;
      try { if (window.parent !== window) clipboard = window.parent.navigator.clipboard; } catch (error) {}
      copy(clipboard, true);
    });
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
      button(words.copy, function () { copy(navigator.clipboard, false, true); });
      document.body.appendChild(panel);
    }
  })(${words});</script>` + html.slice(at);
}
