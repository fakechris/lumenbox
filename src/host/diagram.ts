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
import MarkdownIt from "markdown-it";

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
/** What a character reference stands for, by name or by number; one that stands for nothing is left as it was written. */
function decoded(text: string): string {
  return text.replace(/&(?:#0*(\d{1,7})|#x0*([\da-f]{1,6})|(\w+));/gi, (whole, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return ENTITIES[name] ?? whole;
    const code = decimal !== undefined ? Number(decimal) : Number.parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}
/** The words of one element of a drawing, on one line; "" when it has none. */
function wordsOf(svg: string, tag: "title" | "desc"): string {
  return decoded(new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`, "i").exec(svg)?.[1] ?? "").replace(/\s+/g, " ").trim();
}

/**
 * The page's own reading of a message (web/markdown.ts), so that a diagram here is what is a diagram there: in a
 * quote or a list, and not an example inside another code block.
 */
const markdown = new MarkdownIt({ html: false });

interface Block {
  source: string;
  /** Its first line, and the one after its last. */
  from: number; to: number;
  /** What stands before the fence, and before each line under it. */
  indent: string; under: string;
  fence: string; info: string; closed: boolean;
}

/** Every diagram's block in a message, whole or — the message being written, or cut — without its end. */
function blocksIn(text: string, lines: readonly string[]): Block[] {
  if (!/(?:```|~~~)[ \t]*svg/i.test(text)) return [];
  return markdown.parse(text, {}).flatMap(token => {
    if (token.type !== "fence" || token.map === null || token.info.trim().split(/\s+/)[0]!.toLowerCase() !== DIAGRAM_LANGUAGE) return [];
    const [from, to] = token.map, opening = lines[from]!, indent = opening.slice(0, opening.indexOf(token.markup));
    const last = /(`{3,}|~{3,})[ \t]*$/.exec(lines[to - 1] ?? "")?.[1];
    const closed = to - 1 > from && last !== undefined && last[0] === token.markup[0] && last.length >= token.markup.length && token.content.split("\n").length - 1 < to - from - 1;
    return [{ source: token.content.replace(/\n$/, ""), from, to, indent, under: indent.replace(/[^>\s]/g, " "), fence: token.markup, info: token.info, closed }];
  });
}

/** The message with each diagram's block replaced by the lines `draw` gives for it, or left as it is. */
function replaced(text: string, draw: (block: Block, index: number) => string[] | undefined): string {
  const lines = text.split(/\r?\n/), blocks = blocksIn(text, lines);
  if (blocks.length === 0) return text;
  for (const [index, block] of [...blocks.entries()].reverse()) {
    const drawn = draw(block, index);
    if (drawn !== undefined) lines.splice(block.from, block.to - block.from, ...drawn);
  }
  return lines.join("\n");
}
const fenced = (block: Block, source: string): string[] =>
  [`${block.indent}${block.fence}${block.info}`, ...(source === "" ? [] : source.split("\n").map(line => block.under + line)), block.under + block.fence];

/** The source of every diagram in a message, in order. */
export function diagramsIn(text: string): string[] {
  return blocksIn(text, text.split(/\r?\n/)).map(block => block.source);
}

/** The same message with each diagram's source replaced by what `draw` gives for it. */
export function withDiagrams(text: string, draw: (source: string, index: number) => string): string {
  return replaced(text, (block, index) => { const drawn = draw(block.source, index); return drawn === block.source ? undefined : fenced(block, drawn); });
}

/** The same message with a diagram that was cut given its closing line: whatever is written after it is not part of the drawing. */
export function closeDiagrams(text: string): string {
  return replaced(text, block => (block.closed ? undefined : fenced(block, block.source)));
}

/**
 * The same message for a reader that cannot draw: each diagram's block replaced by what `say` makes of its
 * title and description. The rest of the message is untouched.
 */
export function withoutDrawings(text: string, say: (title: string, desc: string) => string): string {
  return replaced(text, block => [(block.indent.trim() === "" ? "" : block.indent) + say(wordsOf(block.source, "title"), wordsOf(block.source, "desc"))]);
}
