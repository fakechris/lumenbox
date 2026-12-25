/**
 * Collapsible global left sidebar (INV-2776): expands to show the multi-sandbox and multi-agent
 * list, or collapses into a compact icon rail so Settings and wide right drawers never crowd into
 * three cramped columns. Manual preference persists in localStorage; entering Settings can
 * auto-collapse and restore on exit when the person did not lock it collapsed.
 */
const NAV_SVG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E";
const SETTINGS_ICO = `${NAV_SVG}%3Ccircle cx='8' cy='8' r='2.5' fill='none' stroke='%23000' stroke-width='1.8'/%3E`
  + "%3Ccircle cx='8' cy='8' r='5.5' fill='none' stroke='%23000' stroke-width='1.5' stroke-dasharray='2 2'/%3E%3C/svg%3E";

function navIcon(path: string) {
  return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black'"
    + " stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='" + path + "'/%3E%3C/svg%3E";
}

export const NEXT_SIDEBAR_COLLAPSE_CSS = `
.side { transition: width .16s ease, padding .16s ease; }
.brand-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-toggle { width: 26px; height: 26px; border-radius: 7px; color: var(--muted); display: inline-flex; align-items: center; justify-content: center; flex: none; margin-left: auto; }
.side-toggle:hover { background: var(--surface); color: var(--text); }
.side-links button[data-nav] { display: flex; align-items: center; gap: 10px; }
.side-links button[data-nav]::before { content: ""; width: 17px; height: 17px; flex: none; background: currentColor; opacity: .78; -webkit-mask: var(--nav-ico) center / contain no-repeat; mask: var(--nav-ico) center / contain no-repeat; }
.side-links button[data-nav="search"] {
  --nav-ico: url("${navIcon("M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm10 2-4.35-4.35")}");
}
.side-links button[data-nav="work"] {
  --nav-ico: url("${navIcon("M3 6l1.6 1.6L8 4M11 6h10M3 16l1.6 1.6L8 14M11 16h10")}");
}
.side-links button[data-nav="files"] {
  --nav-ico: url("${navIcon("M3 7V5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7zm0 2h18")}");
}
.side-links button[data-nav="auto"] {
  --nav-ico: url("${navIcon("M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9zM12 7v5l3.5 2")}");
}
.side-links button[data-nav="boxes"] {
  --nav-ico: url("${navIcon("M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10")}");
}
.side-links button[data-nav="settings"] { --nav-ico: url("${SETTINGS_ICO}"); }
@media (min-width: 721px) {
  body[data-side-collapsed="1"] .side { width: 64px; padding: 14px 8px; align-items: center; }
  body[data-side-collapsed="1"] .brand { padding: 0 0 8px; flex-direction: column; gap: 6px; width: 100%; }
  body[data-side-collapsed="1"] .brand-home { flex: none; }
  body[data-side-collapsed="1"] .brand-title { display: none; }
  body[data-side-collapsed="1"] .side-toggle { margin-left: 0; }
  body[data-side-collapsed="1"] #box-members,
  body[data-side-collapsed="1"] .side-add,
  body[data-side-collapsed="1"] .teams,
  body[data-side-collapsed="1"] .sandbox-line,
  body[data-side-collapsed="1"] .sandbox-why,
  body[data-side-collapsed="1"] #needs-list,
  body[data-side-collapsed="1"] #needs-meta { display: none !important; }
  body[data-side-collapsed="1"] .side-needs-box { width: 100%; }
  body[data-side-collapsed="1"] .needs { justify-content: center; padding: 6px 4px; font-size: 11px; width: 100%; }
  body[data-side-collapsed="1"] .agents { width: 100%; align-items: center; }
  body[data-side-collapsed="1"] .agent { width: 44px; height: 44px; padding: 0; justify-content: center; position: relative; }
  body[data-side-collapsed="1"] .agent .body,
  body[data-side-collapsed="1"] .agent .chip { display: none; }
  body[data-side-collapsed="1"] .agent .chip-need {
    display: inline-flex; position: absolute; right: 2px; top: 2px; width: 14px; height: 14px; padding: 0; font-size: 0;
    border-radius: 50%; background: var(--warn); box-shadow: 0 0 0 2px var(--rail); z-index: 2;
  }
  body[data-side-collapsed="1"] .agent:has(.chip-need) .count { display: none; }
  body[data-side-collapsed="1"] .agent .dot { position: absolute; right: 5px; bottom: 5px; box-shadow: 0 0 0 2px var(--rail); }
  body[data-side-collapsed="1"] .agent .count { position: absolute; right: 2px; top: 2px; min-width: 16px; height: 16px; line-height: 16px; font-size: 10px; }
  body[data-side-collapsed="1"] .side-links { width: 100%; align-items: center; }
  body[data-side-collapsed="1"] .side-links button[data-nav] { width: 44px; height: 36px; padding: 0; justify-content: center; gap: 0; font-size: 0; }
  body[data-side-collapsed="1"] .side-links button[data-nav]::before { width: 17px; height: 17px; }
  body[data-side-collapsed="1"] .side-foot { flex-direction: column; width: 100%; align-items: center; gap: 4px; }
  body[data-side-collapsed="1"] .side-foot a { display: none; }
}
@media (max-width: 720px) {
  .side-toggle { display: none; }
}
`;

export const NEXT_SIDEBAR_COLLAPSE_JS = `
var SIDE_COLLAPSE_KEY = "lumen-side-collapsed";
var sideState = { manual: null, auto: false };

function readSideCollapsedPreference() {
  try {
    var saved = localStorage.getItem(SIDE_COLLAPSE_KEY);
    return saved === "1" ? true : saved === "0" ? false : null;
  } catch (error) {
    return null;
  }
}

function writeSideCollapsedPreference(collapsed) {
  try { localStorage.setItem(SIDE_COLLAPSE_KEY, collapsed ? "1" : "0"); } catch (error) {}
}

function isSideCollapsed() {
  if (sideState.manual !== null) return sideState.manual;
  return !!sideState.auto;
}

function applySideCollapse() {
  var collapsed = isSideCollapsed();
  if (document.body && document.body.dataset) {
    if (collapsed) document.body.dataset.sideCollapsed = "1";
    else delete document.body.dataset.sideCollapsed;
  }
  var toggle = $("side-toggle");
  if (toggle) {
    toggle.setAttribute("aria-expanded", String(!collapsed));
    var label = t(collapsed ? "ui.next.side.expand" : "ui.next.side.collapse");
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
    toggle.textContent = collapsed ? "»" : "«";
  }
}

function toggleSideCollapse() {
  var nextCollapsed = !isSideCollapsed();
  sideState.manual = nextCollapsed;
  writeSideCollapsedPreference(nextCollapsed);
  applySideCollapse();
}

function syncSideCollapseForContext() {
  var width = typeof window !== "undefined" && typeof window.innerWidth === "number" ? window.innerWidth : 1440;
  var mediumDesktop = width > 720 && width < 1280;
  var inSettings = typeof next !== "undefined" && (next.view === "settings" || next.view === "system");
  var wideRightOpen = ($("screen") && !$("screen").hidden) || ($("member") && !$("member").hidden);
  sideState.auto = !!(mediumDesktop && (inSettings || wideRightOpen));
  applySideCollapse();
}

function sideCollapseStart() {
  sideState.manual = readSideCollapsedPreference();
  var toggle = $("side-toggle");
  if (toggle) toggle.addEventListener("click", toggleSideCollapse);
  document.querySelectorAll(".side-links [data-nav]").forEach(function (button) {
    if (!button.title) button.title = button.textContent.trim();
  });
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("resize", syncSideCollapseForContext);
  }
  syncSideCollapseForContext();
}
`;
