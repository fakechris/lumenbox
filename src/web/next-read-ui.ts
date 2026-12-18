/**
 * One read, as a page holds it (INV-3277): being read, failed, or ready with what was read.
 *
 * A read kept as "null until it arrives" cannot tell three things apart: still reading, could not be read, and read and
 * empty. The page then says "there is none" for all three, which is a statement about the world it has no ground for
 * in two of them. So a read is one of three states by name, and "there is none" may only be said of a read that is
 * ready. A newer read of the same thing replaces the older; an older answer arriving late is dropped, and so is any
 * answer for something the page has since left.
 */
export const NEXT_READ_JS = `
/**
 * Starts a read into holder[key]. "start" returns the promise; "still" says whether the holder is still what the page
 * shows; "redraw" is called when the read changes state. A read that is ready keeps its value on show while it is read
 * again ("stale"), so a refresh does not blank what is on the screen.
 */
function pageRead(holder, key, start, still, redraw) {
  var before = holder[key];
  var mine = holder[key] = { state: "loading", value: before && before.value, stale: !!(before && (before.state === "ready" || before.stale)) };
  mine.again = function () { pageRead(holder, key, start, still, redraw); redraw(); };
  var own = function () { return holder[key] === mine && still(); };
  start().then(function (value) { if (!own()) return; mine.state = "ready"; mine.value = value; mine.stale = false; redraw(); },
    function (error) { if (!own()) return; mine.state = "failed"; mine.error = error && error.message ? error.message : String(error); redraw(); });
  return mine;
}

/** Whether a read has something to show: ready, or being read again over what an earlier read brought. */
function pageReadHas(read) { return !!read && (read.state === "ready" || read.stale === true); }

/** What is said in place of a read that has nothing to show yet: that it is being read, or that it failed, with a way to read it again. */
function pageReadNote(read) {
  if (!read || (read.state === "loading" && !read.stale)) return el("div", "why", t("ui.next.auto.reading"));
  if (read.state !== "failed") return null;
  var box = el("div", "why", t("ui.next.read.failed", { error: read.error || "" })), again = el("button", "act", t("ui.next.read.again"));
  again.addEventListener("click", function () { read.again(); });
  box.appendChild(again);
  return box;
}
`;
