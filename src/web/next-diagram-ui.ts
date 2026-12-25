/**
 * A diagram drawn where an agent wrote it: a ```svg block in anything the page renders as Markdown.
 *
 * It is shown as an image, and that is the safety property. The words of a message are inert because raw HTML is off
 * (markdown.ts), and a drawing put into the page's own document would undo that: SVG carries scripts, event handlers
 * and links, and the page's policy allows inline script (browser-guard.ts). In an `<img>` a browser runs no script,
 * loads nothing the drawing names and takes no input, so nothing here has to list what is dangerous in SVG. The
 * address is `data:` and not `blob:` for the same reason: opened in a tab of its own, a `blob:` page would be this
 * installation's origin, and a `data:` one is nobody's. An SVG file an agent hands over is still not
 * shown (task-deliverables.ts, INV-1923).
 *
 * An image cannot see the page's style either, so the page puts it in: the classes and colours of host/diagram.ts for
 * the theme in use, and again when the person switches it. The source stays under the drawing, folded: it is what a
 * person copies, and what is shown when it is not a drawing a browser can read.
 */
import { DIAGRAM_LANGUAGE, diagramPrelude } from "../host/diagram.ts";

export const NEXT_DIAGRAM_CSS = `
.diagram { margin: 4px 0 12px; }
.diagram-view { overflow-x: auto; }
.diagram-view img { display: block; width: 100%; height: auto; }
.diagram-wait { display: flex; align-items: center; justify-content: center; min-height: 120px; border: 1px dashed var(--border-strong); border-radius: 8px; color: var(--muted); font-size: 13px; }
.diagram-source { margin-top: 4px; color: var(--muted); font-size: 12px; } .diagram-source summary { cursor: pointer; }
.diagram-source pre { max-height: 320px; color: var(--text); }
`;

export const NEXT_DIAGRAM_JS = String.raw`
function diagramTheme() { return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"; }

/**
 * A drawing as an image for this theme, or null when it is not one. Read by the browser's HTML parser into a document
 * of its own, which runs and loads nothing: it forgives what a model gets wrong and XML does not (a bare "&", "&nbsp;",
 * no xmlns), and what is written back is well-formed. More than the one drawing in there is text that broke out of it.
 */
function diagramImage(source, theme) {
  var doc = new DOMParser().parseFromString(source, "text/html"), svg = doc.body.firstElementChild;
  if (!svg || svg.localName !== "svg" || doc.body.children.length !== 1) return null;
  var box = String(svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4) box = [0, 0, parseFloat(svg.getAttribute("width")), parseFloat(svg.getAttribute("height"))];
  if (!box.every(Number.isFinite) || !(box[2] > 0) || !(box[3] > 0)) return null;
  var said = ["title", "desc"].map(function (tag) { var node = svg.querySelector(tag); return node ? node.textContent.replace(/\s+/g, " ").trim() : ""; }).filter(Boolean);
  // An image has the size its own root says, and "100%" of nothing is none.
  svg.setAttribute("viewBox", box.join(" ")); svg.setAttribute("width", box[2]); svg.setAttribute("height", box[3]);
  svg.insertAdjacentHTML("afterbegin", diagramImage.prelude[theme]);
  return { width: box[2], height: box[3], said: said.join(". ") || svg.getAttribute("aria-label") || "",
    url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg)) };
}
diagramImage.prelude = ${JSON.stringify({ light: diagramPrelude("light"), dark: diagramPrelude("dark") })};

/** The image, or null: a source the browser refuses is shown as text, never an error in the thread. Kept, since a live reply is drawn again at every word. */
function diagramOf(source, theme) {
  var key = theme + "\n" + source, kept = diagramOf.kept;
  if (kept.has(key)) return kept.get(key);
  var image = null;
  try { image = diagramImage(source, theme); } catch (error) {}
  if (kept.size >= 40) kept.delete(kept.keys().next().value);
  kept.set(key, image);
  return image;
}
diagramOf.kept = new Map();

/** The block as the page shows it: the drawing, a line while it is still being written, or its source when it cannot be drawn. */
function diagramBlock(source, writing, escape) {
  var whole = /<\/svg\s*>/i.test(source), image = whole ? diagramOf(source, diagramTheme()) : null;
  if (!whole && writing) return '<div class="diagram diagram-wait">' + escape(t("ui.next.diagram.drawing")) + "</div>";
  var view = image
    ? '<div class="diagram-view"><img src="' + escape(image.url) + '" alt="' + escape(image.said || t("ui.next.diagram.unnamed")) + '" width="' + image.width + '" height="' + image.height +
      '" style="max-width:' + image.width + "px;min-width:min(" + image.width + 'px,460px)"></div>'
    : '<div class="why">' + escape(t("ui.next.diagram.unreadable")) + "</div>";
  return '<div class="diagram">' + view + '<details class="diagram-source" data-fold-key="' + escape("diagram:" + source.length + ":" + (image ? image.said : "")) + '"' + (image ? "" : " open") + "><summary>" +
    escape(t("ui.next.diagram.source")) + '</summary><pre><code class="language-${DIAGRAM_LANGUAGE}">' + escape(source) + "</code></pre></details></div>";
}

/** The renderer's hook: a code block in this one language is a diagram, every other stays what it was. env.live: the reply is still being written. */
function drawsDiagrams(renderer) {
  var code = renderer.renderer.rules.fence, escape = renderer.utils.escapeHtml;
  renderer.renderer.rules.fence = function (tokens, index, options, env, self) {
    var token = tokens[index];
    if (token.info.trim().split(/\s+/)[0].toLowerCase() !== "${DIAGRAM_LANGUAGE}") return code(tokens, index, options, env, self);
    return diagramBlock(token.content, !!(env && env.live), escape);
  };
}

/** Every drawing on the page again, in the theme now in use. */
function redrawDiagrams() {
  document.querySelectorAll(".diagram-view img").forEach(function (shown) {
    var image = diagramOf(shown.closest(".diagram").querySelector("code").textContent, diagramTheme());
    if (image) shown.src = image.url;
  });
}

if (markdown) {
  drawsDiagrams(markdown);
  new MutationObserver(redrawDiagrams).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}
`;
