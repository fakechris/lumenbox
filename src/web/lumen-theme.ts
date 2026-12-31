const light = `:root {
  --reading-measure: 40em; --sidebar: var(--rail); --radius-input: 8px;
  --bg: #fdfdfc; --rail: #f5f5f4; --surface: #ffffff; --border: #e6e6e4; --border-strong: #d4d4d2;
  --text: #222326; --soft: #46484e; --muted: #676971;
  --accent: #373855; --accent-soft: #e9e9f3; --blue: #2563bb; --blue-soft: #dbe7f7;
  --ok: #2f7d52; --ok-soft: #e4f0e8; --warn: #88510b; --warn-soft: #fff4e1; --bad: #b04545; --bad-soft: #fbe9e7;
}
`;
const dark = `html[data-theme="dark"] {
  color-scheme: dark;
  --bg: #17181b; --rail: #131417; --surface: #202125; --border: #303136; --border-strong: #45474e;
  --text: #e6edf5; --soft: #c2cfde; --muted: #aaadb7;
  --accent: #cbccef; --accent-soft: #333447; --blue: #6aa5f8; --blue-soft: rgba(59,130,246,.18);
  --ok: #4ecb86; --ok-soft: rgba(34,197,94,.15); --warn: #f0b34a; --warn-soft: rgba(245,158,11,.14); --bad: #f08a8a; --bad-soft: rgba(240,90,90,.14);
}
html[data-theme="dark"] .brand .logo { background: #e6edf5; color: #17181b; border-color: #e6edf5; }
html[data-theme="dark"] .act-primary { color: #17181b; } html[data-theme="dark"] .act { --btn-border: #56657a; }
`;

export const LUMEN_BASE = light + dark;
// The sign-in page runs without scripts or browser storage.
export const SYSTEM_BASE = light + "@media (prefers-color-scheme: dark) {\n" +
  dark.replaceAll('html[data-theme="dark"]', ":root") + "}\n";

export const LUMEN_TYPE = `* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { font: 14px/1.55 "IBM Plex Sans", "PingFang SC", "Microsoft YaHei", system-ui, "Noto Sans CJK SC", sans-serif; color: var(--text); background: var(--bg); display: flex; }
button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; padding: 0; }
a { color: inherit; }
[hidden] { display: none !important; }
`;

export const LUMEN_BRAND = `.brand { font-size: 16px; letter-spacing: -.025em; display: flex; align-items: center; gap: 10px; font-weight: 600; padding: 0 6px 8px; }
.brand .logo { width: 26px; height: 26px; border-radius: 7px; background: var(--text); color: var(--bg); display: grid; place-items: center; font-weight: 700; font-size: 13px; }
.brand-home { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; color: inherit; text-decoration: none; }
a.brand-home:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 8px; }
`;

export const LUMEN_ACTIONS = `.act, .act-primary, .act-danger { padding: 6px 14px; border-radius: 8px; border: 1px solid var(--btn-border, var(--border-strong)); background: var(--surface); color: var(--text); }
.act, .act-primary, .act-danger { font-size: 13px; font-weight: 500; flex: none; cursor: pointer; box-shadow: none; }
.act:hover { background: var(--rail); border-color: var(--soft); } .act-danger:hover { background: var(--bad-soft); }
.act-primary { background: var(--accent); color: #fff; border-color: var(--accent); } .act-primary:hover { filter: brightness(.92); }
.act-danger { color: var(--bad); border-color: var(--bad); } .act:disabled, .act-primary:disabled { opacity: .5; cursor: default; }
`;

export const LUMEN_THEME = `// Before anything is drawn: the theme the person chose, else the one their system asks for. The key is the classic page's.
(function () {
  var saved = null; try { saved = localStorage.getItem("lumen-theme"); } catch (error) {}
  var dark = saved ? saved === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
})();
`;
