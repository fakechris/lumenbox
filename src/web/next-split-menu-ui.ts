/**
 * The menu behind a split button's caret, wherever the page draws one: the broader scopes of a consent (next-cards-ui.ts,
 * next-local-ui.ts), "Remind me later" beside a refusal (next-need-ui.ts), the work's "…" (next-stop-work-ui.ts).
 *
 * One rule for all of them. One menu is open on the page at a time: opening one closes any other, so a menu left open on
 * one card never covers the next card's title and buttons (INV-2559). And a menu opens upward when below the button it
 * would be cut off — by the composer under the conversation, or the bottom of the window — so every choice in it can be
 * seen and pressed without scrolling (INV-2560).
 */
export const NEXT_SPLIT_MENU_CSS = `
.split-act { position: relative; display: inline-flex; align-items: stretch; }
.split-act .split-main { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.split-act .split-caret { border-top-left-radius: 0; border-bottom-left-radius: 0; border-left: 1px solid rgba(255,255,255,.28); padding: 4px 8px; }
html[data-theme="dark"] .split-act .split-caret { border-left-color: rgba(15,18,24,.35); }
.split-menu { position: absolute; left: 0; top: calc(100% + 4px); z-index: 25; min-width: 210px; max-width: 320px; padding: 4px; display: flex; flex-direction: column; gap: 2px; box-sizing: border-box; overflow-y: auto; }
.split-menu > * { flex: none; }
.split-menu.up { top: auto; bottom: calc(100% + 4px); }
.split-menu { background: var(--surface); border: 1px solid var(--border-strong); border-radius: 10px; box-shadow: 0 10px 28px rgba(0,0,0,.14); }
.split-menu[hidden] { display: none; }
.split-menu button { text-align: left; padding: 7px 10px; border-radius: 7px; font-size: 13px; color: var(--text); }
.split-menu button:hover { background: var(--rail); }
.split-menu .why { padding: 4px 10px 6px; font-size: 11.5px; white-space: normal; }
`;

export const NEXT_SPLIT_MENU_JS = `
/**
 * Wires a caret to its menu. \`open\` is whether the menu is drawn open (a redraw keeps an open menu open); \`toggled(open)\`
 * records it where the redraw reads it. Pressing the caret closes every other menu on the page first.
 */
function wireSplitMenu(caret, menu, open, toggled) {
  caret.setAttribute("aria-haspopup", "menu"); caret.setAttribute("aria-expanded", String(!!open));
  menu.setAttribute("role", "menu"); menu.hidden = !open;
  // Drawn open by a redraw: placed as soon as the drawing is on the page, where there is something to measure. Above until then:
  // below, it would lengthen the conversation, and somebody reading its end was moved down by the menu's height (INV-3922).
  if (open) { if (menu.classList && menu.classList.add) menu.classList.add("up"); Promise.resolve().then(function () { placeSplitMenu(menu); }); }
  caret.addEventListener("click", function (event) {
    if (event && event.stopPropagation) event.stopPropagation(); // the page's own click closes menus (cardsStart)
    var openNow = menu.hidden;
    closeSplitMenus();
    if (toggled) toggled(openNow); // before it is shown: a menu filled as it opens is placed with what it holds
    if (openNow) { menu.hidden = false; caret.setAttribute("aria-expanded", "true"); placeSplitMenu(menu); }
  });
}

/**
 * Below the button, unless that would cut the menu off and above has more room. What cuts it off is the nearest box that
 * clips what it holds (the conversation scrolls inside one; the composer is outside it), else the window. Taller than the
 * room on its side, it scrolls inside itself, its choices first (INV-3922).
 */
function placeSplitMenu(menu) {
  if (menu.hidden || !menu.classList || !menu.getBoundingClientRect || typeof window === "undefined") return;
  menu.classList.remove("up"); menu.style.maxHeight = "";
  var top = 0, bottom = window.innerHeight, own = menu.getBoundingClientRect(), anchor = menu.parentNode.getBoundingClientRect();
  for (var node = menu.parentNode; node && node.nodeType === 1 && node !== document.body; node = node.parentNode) {
    if (getComputedStyle(node).overflowY === "visible") continue;
    var clip = node.getBoundingClientRect();
    top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
    break;
  }
  var up = own.bottom > bottom && anchor.top - top > bottom - anchor.bottom, room = (up ? anchor.top - top : bottom - anchor.bottom) - 8;
  if (up) menu.classList.add("up");
  if (own.bottom - own.top > room) menu.style.maxHeight = Math.max(80, Math.floor(room)) + "px";
}

/** Every menu closed, and forgotten where a redraw would draw it open again. */
function closeSplitMenus() {
  if (typeof cards !== "undefined") cards.splitOpen = "";
  Object.keys(store.ui.forms).forEach(function (key) { if (key.indexOf("more:") === 0) delete store.ui.forms[key]; }); // the work's "…" menu (next-stop-work-ui.ts), the times to put a request off to (next-need-ui.ts)
  if (typeof localUi !== "undefined") localUi.always = "";
  document.querySelectorAll(".split-menu").forEach(function (node) { node.hidden = true; });
  document.querySelectorAll(".split-act [aria-haspopup]").forEach(function (node) { node.setAttribute("aria-expanded", "false"); });
}
`;
