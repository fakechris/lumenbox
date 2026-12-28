// Native MathML keeps formulas selectable without downloading fonts or stylesheets.
export const NEXT_MATH_CSS = `
.math-display { display: block; max-width: 100%; overflow-x: auto; padding-block: .4em; }
.math-display math { min-width: max-content; }
`;

export const NEXT_MATH_JS = String.raw`
if (markdown && window.katex) {
  // Before escapes and emphasis consume TeX punctuation, but only where Markdown parses inline text.
  markdown.inline.ruler.before("escape", "math", function (state, silent) {
    var start = state.pos, src = state.src;
    if (src[start] !== "\\" && src[start] !== "$") return false;
    var open = src.slice(start, start + 2);
    if (open[0] === "$" && open !== "$$") open = "$";
    var close = open === "\\(" ? "\\)" : open === "\\[" ? "\\]" : open[0] === "$" ? open : "";
    if (!close) return false;
    var from = start + open.length, display = open === "\\[" || open === "$$";
    if (open === "$" && (/\s/.test(src[from]) || src[start - 1] === "$")) return false;
    var end = from;
    while (end < state.posMax && end - from < 8192) {
      if (src.startsWith(close, end)) break;
      if (!display && src[end] === "\n") return false;
      end += src[end] === "\\" ? 2 : 1;
    }
    if (end + close.length > state.posMax || !src.startsWith(close, end) || end === from) return false;
    // Two prices ("$5 and $10") are not an expression.
    if (open === "$" && (/\s/.test(src[end - 1]) || /[0-9$]/.test(src[end + 1]))) return false;
    if (!silent) {
      var token = state.push("math", "math", 0);
      token.content = src.slice(from, end);
      token.markup = open;
      token.meta = { display: display, close: close };
    }
    state.pos = end + close.length;
    return true;
  });
  markdown.renderer.rules.math = function (tokens, index) {
    var token = tokens[index];
    try {
      var math = window.katex.renderToString(token.content, {
        displayMode: token.meta.display, output: "mathml", trust: false, maxSize: 10, maxExpand: 500, strict: "ignore"
      });
      return token.meta.display ? '<span class="math-display">' + math + '</span>' : math;
    } catch {
      return markdown.utils.escapeHtml(token.markup + token.content + token.meta.close);
    }
  };
}
`;
