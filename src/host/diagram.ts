/**
 * A diagram in a reply: an `svg` code block the page draws where it stands (docs/79 §14).
 *
 * What the agent that writes one and the page that draws it have to agree on, with no Node in it: the block's
 * language, the classes a drawing may use and what each looks like in the light and the dark page. The guide an
 * agent reads (diagram-skill.ts) and the style the page puts into the drawing (web/next-diagram-ui.ts) are both
 * made from here, so a class the guide names is one the page knows.
 *
 * The drawing says what a thing is (`c-blue`, `th`, `arr`) and never what colour that is: the page is light or dark
 * by the reader's choice, which the agent cannot see and which may change after the reply was written.
 */

/** The language of the code block: ```svg. */
export const DIAGRAM_LANGUAGE = "svg";

export type DiagramTheme = "light" | "dark";
/** A box's fill, its border, the words in it and the quieter words in it. */
export interface NodeColors { bg: string; border: string; text: string; sub: string }

/** The colour classes, each a node's four colours. Tested for contrast: words on their fill, in both themes. */
export const DIAGRAM_COLORS: Readonly<Record<string, Readonly<Record<DiagramTheme, NodeColors>>>> = {
  "c-gray": { light: { bg: "#f1f1ef", border: "#a9aaad", text: "#2b2c30", sub: "#5a5c63" }, dark: { bg: "#2a2b30", border: "#6a6d76", text: "#e8eaee", sub: "#b4b7c0" } },
  "c-blue": { light: { bg: "#e6eefa", border: "#7fa6dc", text: "#173f78", sub: "#2f5c9c" }, dark: { bg: "#1b2c45", border: "#4a78b5", text: "#d6e6fb", sub: "#9fc0ec" } },
  "c-teal": { light: { bg: "#e0f1ee", border: "#6fb3a8", text: "#0f4a43", sub: "#2a6a61" }, dark: { bg: "#15322f", border: "#3d8377", text: "#cdeee8", sub: "#8fcabf" } },
  "c-green": { light: { bg: "#e6f2e9", border: "#82b795", text: "#1d4f33", sub: "#346b4a" }, dark: { bg: "#1a3325", border: "#458660", text: "#d3efdd", sub: "#95cbaa" } },
  "c-amber": { light: { bg: "#fdf1dc", border: "#d6a85c", text: "#5c3806", sub: "#7d5115" }, dark: { bg: "#3a2b12", border: "#8f6b2c", text: "#fbe6bf", sub: "#dcb775" } },
  "c-red": { light: { bg: "#fbe9e7", border: "#dc9a94", text: "#7a2622", sub: "#9a3b36" }, dark: { bg: "#3e2221", border: "#a05a55", text: "#fbdcd9", sub: "#e5a49f" } },
  "c-purple": { light: { bg: "#eeebf9", border: "#a99bdb", text: "#3c2c7d", sub: "#5a489f" }, dark: { bg: "#2b2645", border: "#7667b5", text: "#e3ddfa", sub: "#b9addf" } },
};

/** What stands on the page itself, outside any box: words and quieter words are the page's own `--text` and `--muted`. */
export const DIAGRAM_PAGE: Readonly<Record<DiagramTheme, { text: string; muted: string; line: string }>> = {
  light: { text: "#222326", muted: "#676971", line: "#7b7d85" },
  dark: { text: "#e6edf5", muted: "#aaadb7", line: "#8b8e98" },
};

const FONT = '"IBM Plex Sans","PingFang SC","Microsoft YaHei",system-ui,sans-serif';
/** The arrowhead the page adds, so a drawing need not define one. */
export const DIAGRAM_ARROW = "lumen-arrow";

const nodeVars = (colors: NodeColors): string =>
  `--node-bg:${colors.bg};--node-border:${colors.border};--node-text:${colors.text};--node-text-sub:${colors.sub}`;

/**
 * What the page puts at the start of a drawing: a drawing shown as an image cannot see the page's own style.
 * Every rule fills a gap (`:not([fill])`): what the drawing says itself stands, including `var(--node-bg)`.
 */
export function diagramPrelude(theme: DiagramTheme): string {
  const page = DIAGRAM_PAGE[theme], inNode = `:is(${Object.keys(DIAGRAM_COLORS).map(name => `.${name}`).join(",")})`;
  const shape = ":is(rect,circle,ellipse,polygon)";
  const style = [
    `svg{${nodeVars(DIAGRAM_COLORS["c-gray"]![theme])};color:${page.text};font-family:${FONT};font-size:14px}`,
    ...Object.entries(DIAGRAM_COLORS).map(([name, colors]) => `.${name}{${nodeVars(colors[theme])}}`),
    `${shape}:not([fill]){fill:var(--node-bg)}`,
    `${shape}:not([stroke]){stroke:var(--node-border)}`,
    `.zone:not([fill]){fill:none}`,
    `.zone:not([stroke]){stroke:${page.line};stroke-dasharray:5 4}`,
    `text:not([fill]){fill:${page.text}}`,
    `.ts:not([fill]){fill:${page.muted}}`,
    `${inNode} text:not([fill]){fill:var(--node-text)}`,
    `${inNode} .ts:not([fill]){fill:var(--node-text-sub)}`,
    `.th{font-size:14px;font-weight:500}`,
    `.ts{font-size:12px}`,
    `:is(.arr,.leader):not([fill]){fill:none}`,
    `:is(.arr,.leader):not([stroke]){stroke:${page.line}}`,
    `.arr:not([stroke-width]){stroke-width:1.5}`,
    `.leader:not([stroke-dasharray]){stroke-dasharray:4 3}`,
    `.arr:not([marker-end]):not([marker-start]){marker-end:url(#${DIAGRAM_ARROW})}`,
  ].join("");
  return `<style>${style}</style><defs><marker id="${DIAGRAM_ARROW}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">` +
    `<path d="M2 1L8 5L2 9" fill="none" stroke="${page.line}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>`;
}

const ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", amp: "&" };
/** The words of one element of a drawing, on one line; "" when it has none. */
function wordsOf(svg: string, tag: "title" | "desc"): string {
  const inner = new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`, "i").exec(svg)?.[1] ?? "";
  return inner.replace(/&(\w+);/g, (whole, name: string) => ENTITIES[name] ?? whole).replace(/\s+/g, " ").trim();
}

/** A diagram's block in a message, whole or — the message being written, or cut — without its end: its opening line, its source, its closing line. */
const BLOCK = new RegExp(`^([ \\t]*(\`{3,}|~{3,})[ \\t]*${DIAGRAM_LANGUAGE}\\b[^\\n]*)(?:\\n([\\s\\S]*?)(\\n[ \\t]*\\2[\`~]*[ \\t]*$|$(?![\\s\\S]))|$(?![\\s\\S]))`, "gim");

/** The source of every diagram in a message, in order. */
export function diagramsIn(text: string): string[] {
  return [...text.matchAll(BLOCK)].map(match => match[3] ?? "");
}

/** The same message with each diagram's source replaced by what `draw` gives for it; a block that was cut is closed. */
export function withDiagrams(text: string, draw: (source: string, index: number) => string): string {
  let index = 0;
  return text.replace(BLOCK, (_whole, opening: string, fence: string, source: string | undefined, closing: string | undefined) => {
    const drawn = draw(source ?? "", index++);
    return drawn === "" ? "" : `${opening}\n${drawn}${closing || `\n${fence}`}`;
  });
}

/**
 * The same message for a reader that cannot draw: each diagram's block replaced by what `say` makes of its
 * title and description. The rest of the message is untouched.
 */
export function withoutDrawings(text: string, say: (title: string, desc: string) => string): string {
  return text.replace(BLOCK, (_whole, _opening: string, _fence: string, svg: string | undefined) => say(wordsOf(svg ?? "", "title"), wordsOf(svg ?? "", "desc")));
}
