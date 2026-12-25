/**
 * What is wrong with a diagram, read off its source before the person sees it (docs/79 §14).
 *
 * Two kinds of thing, each said with what would fix it: the page could not draw it, or would draw it with part of it
 * lost — and words that run past their box, which SVG never wraps and a model cannot see. Nothing here is taste: a
 * drawing that is only ugly passes, because each problem named costs another call of the model (diagram-repair.ts).
 *
 * The width of words is an estimate. No font is loaded here and the reader's is not known, so a line is
 * reported only when it misses by more than the estimate can be off.
 */

/** Elements of HTML. In an SVG the browser's parser ends the drawing at one, and what follows is lost. */
const HTML = new Set(["b", "big", "br", "center", "code", "div", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "li", "ol", "p", "pre", "s", "small", "span", "strong", "sub", "sup", "table", "u", "ul"]);
/** Definitions: drawn where they are used, so where they stand says nothing. */
const UNDRAWN = new Set(["defs", "marker", "symbol", "clippath", "mask", "pattern", "style", "title", "desc", "metadata"]);
const SHAPES = new Set(["rect", "circle", "ellipse", "polygon"]);

interface Element { name: string; attrs: Map<string, string>; children: (Element | string)[] }
interface Box { left: number; top: number; right: number; bottom: number }

/** The end of a tag that starts at `from`: the first ">" outside quotes, or -1. */
function tagEnd(source: string, from: number): number {
  let quote = "";
  for (let at = from; at < source.length; at++) {
    const c = source[at]!;
    if (quote !== "") { if (c === quote) quote = ""; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return at;
  }
  return -1;
}

const decoded = (text: string): string => text.replace(/&(?:#\d+|#x[\da-f]+|\w+);/gi, "x");
const short = (text: string): string => { const one = text.replace(/\s+/g, " ").trim(); return one.length > 24 ? `${one.slice(0, 24)}…` : one; };

/** The drawing as a tree, or the first thing that stops it being one. */
function parse(source: string): { root: Element } | { problem: string } {
  const top: Element = { name: "", attrs: new Map(), children: [] }, open = [top];
  for (let at = 0; at < source.length;) {
    const next = source.indexOf("<", at), text = source.slice(at, next < 0 ? source.length : next);
    if (text !== "") open.at(-1)!.children.push(text);
    if (next < 0) break;
    const skipped = /^<(?:!--[\s\S]*?-->|\?[\s\S]*?\?>|!\[CDATA\[[\s\S]*?\]\]>|![^>]*>)/.exec(source.slice(next, next + 20_000));
    if (skipped) { at = next + skipped[0].length; continue; }
    if (!/^<\/?[a-z]/i.test(source.slice(next, next + 3))) { open.at(-1)!.children.push("<"); at = next + 1; continue; }
    const end = tagEnd(source, next);
    if (end < 0) return { problem: `The tag that starts \`${short(source.slice(next))}\` never ends: a quote or a ">" is missing.` };
    const tag = source.slice(next + 1, end), closing = tag.startsWith("/"), name = /^\/?([\w:-]+)/.exec(tag)![1]!.toLowerCase();
    at = end + 1;
    if (HTML.has(name) && !open.some(one => one.name === "foreignobject")) return {
      problem: `\`<${name}>\` is HTML and ends the drawing there. Use a second \`<text>\` for a new line, and a class for emphasis.`,
    };
    if (closing) {
      const last = open.at(-1)!;
      if (last.name !== name) return {
        problem: open.length === 1 ? `\`</${name}>\` closes nothing.` :
          `\`</${name}>\` comes where \`<${last.name}>\` is still open. Close \`<${last.name}>\` first (a shape with nothing in it ends in \`/>\`).`,
      };
      open.pop();
      continue;
    }
    const element: Element = { name, attrs: new Map(), children: [] };
    for (const [, key, double, single, bare] of tag.replace(/\/$/, "").slice(name.length).matchAll(/([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) element.attrs.set(key!.toLowerCase(), double ?? single ?? bare ?? "");
    open.at(-1)!.children.push(element);
    if (!tag.endsWith("/")) open.push(element);
  }
  if (open.length > 1) return { problem: `\`<${open.at(-1)!.name}>\` is never closed.` };
  const roots = top.children.filter((one): one is Element => typeof one !== "string");
  if (roots.length !== 1 || roots[0]!.name !== "svg") return { problem: "The block must hold one `<svg>` and nothing else." };
  return { root: roots[0]! };
}

/** One character's width as a share of the type size: a full square for Chinese, less for Latin by its shape. */
function widthOf(char: string): number {
  if (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u.test(char)) return 1;
  if (/[ijltfrI.,:;'|!()[\]·]/.test(char)) return 0.32;
  if (/[mwMW@%—…→]/.test(char)) return 0.86;
  if (char === " ") return 0.27;
  return /[A-Z&]/.test(char) ? 0.65 : 0.55;
}

/** What a piece of a drawing inherits from what it stands in. */
interface Place { x: number; y: number; size: number; anchor: string; known: boolean }

const number = (value: string | undefined): number | undefined => (value !== undefined && /^\s*-?[\d.]+(?:px)?\s*$/.test(value) ? Number.parseFloat(value) : undefined);

function placed(element: Element, from: Place): Place {
  const style = element.attrs.get("style") ?? "", classes = (element.attrs.get("class") ?? "").split(/\s+/);
  const said = (name: string) => new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(style)?.[1]?.trim() ?? element.attrs.get(name);
  const move = element.attrs.get("transform");
  const shift = move === undefined ? undefined : /^\s*translate\(\s*(-?[\d.]+)(?:[\s,]+(-?[\d.]+))?\s*\)\s*$/.exec(move);
  return {
    x: from.x + Number(shift?.[1] ?? 0), y: from.y + Number(shift?.[2] ?? 0),
    size: number(said("font-size")) ?? (classes.includes("ts") ? 12 : classes.includes("th") || classes.includes("t") ? 14 : from.size),
    anchor: said("text-anchor") ?? from.anchor,
    // Turned or scaled: where it ends up is not worked out here, so nothing is said about it.
    known: from.known && (move === undefined || shift !== null),
  };
}

function boxOf(element: Element, at: Place): Box | undefined {
  const n = (name: string, otherwise?: number) => number(element.attrs.get(name)) ?? otherwise ?? Number.NaN;
  let box: Box;
  if (element.name === "rect") box = { left: n("x", 0), top: n("y", 0), right: n("x", 0) + n("width"), bottom: n("y", 0) + n("height") };
  else if (element.name === "polygon") {
    const points = (element.attrs.get("points") ?? "").trim().split(/[\s,]+/).map(Number), xs = points.filter((_, i) => i % 2 === 0), ys = points.filter((_, i) => i % 2 === 1);
    box = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  } else {
    const rx = n(element.name === "circle" ? "r" : "rx"), ry = n(element.name === "circle" ? "r" : "ry");
    box = { left: n("cx", 0) - rx, top: n("cy", 0) - ry, right: n("cx", 0) + rx, bottom: n("cy", 0) + ry };
  }
  box = { left: box.left + at.x, top: box.top + at.y, right: box.right + at.x, bottom: box.bottom + at.y };
  return Object.values(box).every(Number.isFinite) ? box : undefined;
}

interface Line { words: string; x: number; y: number; width: number; anchor: string }

/** The lines of a `<text>`: a `<tspan>` with an x of its own starts one. */
function linesOf(text: Element, at: Place): Line[] {
  const lines: Line[] = [];
  const walk = (element: Element, place: Place, y: number) => {
    const x = number(element.attrs.get("x")), ownY = number(element.attrs.get("y")) ?? y + (number(element.attrs.get("dy")) ?? 0);
    if (element === text || x !== undefined) lines.push({ words: "", x: (x ?? (element.attrs.has("x") ? Number.NaN : 0)) + place.x, y: ownY + place.y, width: 0, anchor: place.anchor });
    for (const child of element.children) {
      if (typeof child !== "string") { if (child.name === "tspan" && child.attrs.get("transform") === undefined) walk(child, placed(child, place), ownY); continue; }
      const words = decoded(child).replace(/\s+/g, " "), line = lines.at(-1)!, shown = line.words === "" ? words.trimStart() : words;
      line.words += shown;
      line.width += [...shown].reduce((sum, char) => sum + widthOf(char), 0) * place.size;
    }
  };
  walk(text, at, 0);
  return lines.filter(line => line.words.trim() !== "" && Number.isFinite(line.x) && Number.isFinite(line.y));
}

const MOST = 8;
const round = (value: number): number => Math.round(value);

/** Everything wrong with one drawing, each as a sentence that says what to do; empty when it can be shown as it is. */
export function diagramProblems(source: string): string[] {
  if (!/<\/svg\s*>/i.test(source)) return ["The drawing stops before `</svg>`. Write it whole, with fewer parts if it was too long."];
  const parsed = parse(source.trim());
  if ("problem" in parsed) return [parsed.problem];
  const { root } = parsed, view = (root.attrs.get("viewbox") ?? "").trim().split(/[\s,]+/).map(Number);
  const [left, top, width, height] = view.length === 4 ? view : [0, 0, number(root.attrs.get("width")) ?? Number.NaN, number(root.attrs.get("height")) ?? Number.NaN];
  const canvas: Box = { left: left!, top: top!, right: left! + width!, bottom: top! + height! };
  if (!Object.values(canvas).every(Number.isFinite) || !(width! > 0) || !(height! > 0)) return ['The `<svg>` needs its size: viewBox="0 0 680 H".'];

  const shapes: Box[] = [], lines: Line[] = [];
  const walk = (element: Element, from: Place) => {
    if (UNDRAWN.has(element.name)) return;
    const at = placed(element, from);
    if (!at.known) return;
    if (element.name === "text") { if (!element.attrs.has("textlength") && !element.attrs.has("writing-mode")) lines.push(...linesOf(element, at)); return; }
    if (SHAPES.has(element.name)) { const box = boxOf(element, at); if (box) shapes.push(box); }
    for (const child of element.children) if (typeof child !== "string" && child.name !== "svg") walk(child, at);
  };
  walk(root, { x: 0, y: 0, size: 14, anchor: "start", known: true });

  const problems: string[] = [];
  const low = Math.max(...shapes.map(box => box.bottom), ...lines.map(line => line.y));
  if (low > canvas.bottom + 1) problems.push(`The drawing goes down to y=${round(low)} and the canvas ends at ${round(canvas.bottom)}, so the bottom is cut off. Make the viewBox ${round(low + 30 - canvas.top)} high.`);
  const high = Math.min(...shapes.map(box => box.top), ...lines.map(line => line.y));
  if (high < canvas.top - 1) {
    const by = round(canvas.top - high + 30);
    problems.push(`The drawing starts at y=${round(high)} and the canvas at ${round(canvas.top)}, so the top is cut off. Move everything down by ${by} and make the canvas ${by} higher.`);
  }
  const wide = shapes.filter(box => box.right > canvas.right + 1 || box.left < canvas.left - 1);
  if (wide.length > 0) {
    const [from, to] = [Math.min(...wide.map(box => box.left)), Math.max(...wide.map(box => box.right))].map(round);
    const [reach, them] = wide.length === 1 ? ["A shape reaches", "it"] : [`${wide.length} shapes reach`, "them"];
    problems.push(`${reach} from x=${from} to ${to}, past the canvas (${round(canvas.left)} to ${round(canvas.right)}). Move or narrow ${them}.`);
  }
  for (const line of lines) {
    const holder = shapes.filter(box => line.x >= box.left && line.x <= box.right && line.y >= box.top && line.y <= box.bottom)
      .sort((a, b) => (a.right - a.left) * (a.bottom - a.top) - (b.right - b.left) * (b.bottom - b.top))[0];
    const start = line.anchor === "middle" ? line.x - line.width / 2 : line.anchor === "end" ? line.x - line.width : line.x;
    const room = holder ?? canvas, over = Math.max(room.left - start, start + line.width - room.right);
    // A tenth of the line, half of it at each end of a centred one, or a few units: inside what the estimate can be off by.
    if (over <= Math.max(4, line.width * (line.anchor === "middle" ? 0.05 : 0.1))) continue;
    const [what, fix] = holder ? ["box", "two lines or a wider box"] : ["canvas", "or move it"];
    problems.push(`"${short(line.words)}" is about ${round(line.width)} wide and runs past its ${what} (x ${round(room.left)} to ${round(room.right)}). Use fewer words, ${fix}.`);
  }
  return problems.slice(0, MOST);
}
