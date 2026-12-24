/**
 * How the middle and the right share the window (INV-3535). Both keep a width they can be read at: 420px for the
 * conversation, 360px for what is beside it. Where the window holds both, the right can be widened to everything the
 * middle does not need. Where it does not, the right lies over the conversation, which stays under it as it was: back leads
 * out one step at a time, and from the tab's own list it closes. Nothing is made smaller or left out to fit.
 */
export const NEXT_SIDE_FIT_CSS = `
.screen { flex: 0 1 min(46vw, 640px); min-width: 360px; border-left: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0; background: var(--surface); }
body:not([data-side-over="1"]):has(> .screen:not([hidden])):not(:has(> .panel:not([hidden]))) > main { min-width: 420px; }
body[data-side-wide="1"]:not([data-side-over="1"]) > .screen { flex-basis: 100%; }
body[data-side-over="1"] > .screen { position: fixed; top: 0; right: 0; bottom: 0; left: var(--side-left, 0px); min-width: 0; z-index: 5; }
body[data-side-over="1"] > .screen > .screen-body { overflow-x: hidden; }
body[data-side-over="1"] > .scrim, body[data-side-over="1"] > .panel { z-index: 6; }
body[data-side-over="1"] #screen-wide { display: none; }
body[data-side-over="1"] .screen > header #screen-wide + .x { margin-left: auto; }
.screen > header { gap: 8px; }
.screen > header .beside-back { max-width: none; font-size: 13px; }
.screen > header #screen-wide { margin-left: auto; flex: none; width: 28px; font-size: 15px; color: var(--muted); }
.screen > header #screen-wide[aria-pressed="true"] { color: var(--accent); }
.screen > header #screen-wide:not([hidden]) + .x { margin-left: 0; }
/* The line over the conversation is one line at every width: the name whole for as long as it can be, what it does cut short. */
body[data-view="chat"] header.bar { flex-wrap: nowrap; }
body[data-view="chat"] header.bar > :is(button, .chat-avatar) { flex: none; white-space: nowrap; }
body[data-view="chat"] header.bar h1 { flex: 0 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
body[data-view="chat"] header.bar .hint { flex: 1 1 0; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

export const NEXT_SIDE_FIT_JS = `
/** Whether the window holds the conversation and the right side at once. Asked again whenever the window or the list of agents changes width. */
function sideFit() {
  var body = document.body, side = document.querySelector(".side"), left = window.innerWidth > 720 ? side.offsetWidth : 0, over = body.clientWidth - left < 420 + 360;
  body.style.setProperty("--side-left", left + "px");
  if (over) body.dataset.sideOver = "1"; else delete body.dataset.sideOver;
  if (over === screen2.over) return;
  screen2.over = over;
  if (screen2.open) renderScreen();
}
/** The conversation under it takes no key while it is covered, and is untouched. The way out is on the right side's own first line. */
function sideCover(shown) {
  var main = document.querySelector("main"), covers = shown && screen2.over, agent = next.agents[chat.agentId];
  if (main) main.inert = covers;
  $("screen-back").hidden = !covers || !agent || sideHolds(agent.id, screen2.tab);
}
/** The person turned to the conversation: where the right side covers it, it goes. Beside the conversation it stays. */
function sideAway() { if (screen2.over && screen2.open) { screen2.open = false; renderScreen(); } }

/** The right side as wide as the middle leaves it, or as it was. Remembered in this browser. */
function sideWiden(on, keep) {
  var hold = holdMiddle();
  if (on) document.body.dataset.sideWide = "1"; else delete document.body.dataset.sideWide;
  var button = $("screen-wide"), words = t(on ? "ui.next.screen.narrower" : "ui.next.screen.wider");
  button.setAttribute("aria-pressed", String(on)); button.setAttribute("aria-label", words); button.title = words;
  if (hold) hold();
  if (keep) { try { localStorage.setItem("lumen-side-wide", on ? "1" : ""); } catch (error) {} }
}
function sideFitStart() {
  var wide = false; try { wide = localStorage.getItem("lumen-side-wide") === "1"; } catch (error) {}
  sideWiden(wide);
  $("screen-wide").addEventListener("click", function () { sideWiden(document.body.dataset.sideWide !== "1", true); });
  $("screen-back").addEventListener("click", function () { screen2.open = false; renderScreen(); });
  sideFit();
  if (window.ResizeObserver) { var watch = new ResizeObserver(sideFit); watch.observe(document.body); watch.observe(document.querySelector(".side")); }
}
`;
