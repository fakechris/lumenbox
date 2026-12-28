/** One read owner per visible stream. A cursor describes data, never whether a reader is alive.
 * Replacing or closing a read retires its result, its error and its right to schedule another read.
 * A redraw just observes the same reader. Only entry and explicit refresh start one.
 */
export const PANE_POLL_JS = `(function () {
  var current, timer;
  function close() {
    clearTimeout(timer);
    current = null;
  }
  function read(url, accept, reject, again, delay) {
    close();
    var request = current = {};
    getJson(url).then(function (got) {
      if (request !== current) return;
      var more = accept(got);
      if (more && request === current) timer = setTimeout(function () { if (request === current) again(); }, delay);
    }, function (error) { if (request === current) reject(error); });
  }
  return { read: read, close: close, started: function () { return !!current; } };
})()`;
