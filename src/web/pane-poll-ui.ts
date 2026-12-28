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

/** A render checks loading before requesting missing data. A write or an explicit reload
 * always supersedes the old snapshot, even if that snapshot has not arrived yet. */
export const SETTINGS_READ_JS = `
function readSettingsSnapshot(owner, url, accept, reject, redraw) {
  var request = owner.request = {};
  owner.loading = true;
  function settle(apply, value) {
    if (owner.request !== request) return;
    owner.loading = false;
    apply(value);
    if (redraw) redraw();
    else if (next.view === "settings") render();
  }
  getJson(url).then(function (got) { settle(accept, got); }, function (error) { settle(reject, error); });
}
`;
