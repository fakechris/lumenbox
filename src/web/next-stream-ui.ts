export const NEXT_STREAM_JS = `
/**
 * Keep the event stream open (INV-2853, 04-F6). Show the person when it drops and retry if the browser gave up.
 * Compare each connection's checkpoint with the page's position and refresh on a gap, just as on a host reset.
 */
var stream = { source: null, state: "", tries: 0, timer: 0 };
function streamState(value) {
  stream.state = value;
  var line = $("stream-state");
  if (!line) return;
  line.hidden = value === "connected";
  line.textContent = value === "connected" ? "" : t(value === "offline" ? "ui.next.stream.offline" : "ui.next.stream.reconnecting");
}
function streamOpen() {
  var source = new EventSource("/api/events");
  stream.source = source;
  source.onopen = function () {
    if (stream.source !== source) return;
    if (stream.lostAt) console.info("[sse] reconnected after " + (Date.now() - stream.lostAt) + " ms");
    stream.lostAt = 0; stream.tries = 0; streamState("connected");
  };
  source.onmessage = function (message) {
    var event; try { event = JSON.parse(message.data); } catch (error) { return; }
    pageEvent(event, message.lastEventId);
  };
  // Where the stream stands as this connection begins. Ahead of the page with nothing replayed: events were missed.
  if (source.addEventListener) source.addEventListener("checkpoint", function (message) { if (storeCheckpoint(store, message.lastEventId) === "gap") pageEvent({ type: "reset" }, message.lastEventId); });
  source.onerror = function () {
    if (stream.source !== source) return;
    if (!stream.lostAt) stream.lostAt = Date.now();
    // Still trying by itself (readyState 0), or given up (2): then it is opened again here, a little later each time.
    if (source.readyState !== 2) { streamState("reconnecting"); return; }
    source.close(); streamState("offline");
    stream.tries++;
    clearTimeout(stream.timer);
    // EventSource hides the HTTP status. Probe the same origin before reopening a closed stream.
    stream.timer = setTimeout(async function () {
      if (stream.source !== source) return;
      var response;
      try {
        response = await fetch("/api/me", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      } catch (error) { /* A transport failure is not evidence of logout. */ }
      if (stream.source !== source) return;
      if (response && response.status === 401) {
        stream.source = null;
        stream.state = "signed-out";
        var line = $("stream-state"), link = el("a", "", t("ui.next.mine.signInAgain"));
        link.href = location.href;
        link.style.color = "inherit";
        line.replaceChildren(link);
        return;
      }
      streamOpen();
    }, Math.min(30000, 1000 * Math.pow(2, stream.tries - 1)));
  };
}
`;
