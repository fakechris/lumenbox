import { handedFilesIn } from "../channels/drop-files.ts";

export const NEXT_DOCUMENT_CSS = `
a.workspace-file-path[data-document], .delivered-row .file[data-document], .request-file {
  display: inline-flex; align-items: center; gap: 9px; max-width: 100%; vertical-align: middle; overflow-wrap: anywhere;
  border: 1px solid var(--border); border-radius: 9px; padding: 6px 10px; background: var(--surface); text-align: start;
}
a.workspace-file-path[data-document] {
  margin-block: 3px; font-size: .95em; font-weight: 550; line-height: 1.5; color: var(--blue); background: var(--blue-soft); text-decoration: none;
}
a.workspace-file-path[data-document]::after { content: "›"; font: 18px/1 system-ui; }
a.workspace-file-path[data-document]:hover, .delivered-row .file:hover, .delivered-row .file[aria-expanded=true] { border-color: var(--blue); }
[data-document]::before {
  content: attr(data-document); flex: none; padding: 3px 5px; border-radius: 5px; background: var(--blue); color: var(--surface);
  font: 700 11px/1.35 system-ui; letter-spacing: .02em;
}
[data-document=PDF]::before { background: var(--soft); }
.delivered-row .file, .request-file { align-items: center; text-align: start; gap: 9px; }
.delivered-row .file .file-name, .request-file .file-name { white-space: normal; overflow-wrap: anywhere; font-weight: 550; }
.file-folder { display: block; color: var(--muted); font-weight: 400; }
.request-file { margin: 4px 6px 4px 0; font-size: 13px; }
.request-file .file-size { flex: none; color: var(--muted); }
.delivered:has(.preview[data-newest=true] > .delivery-bar) > .delivered-row > a[download],
.delivered .preview[data-newest=true] > a[download] { display: none; }
#panel-inner { overscroll-behavior: contain; }
/* Give the panel room to land on the toolbar even before the article arrives. */
#panel-inner .delivery-loading { min-height: 100dvh; }
#panel-inner .preview > .report, #panel-inner .preview > pre, .delivery-reader .report {
  max-height: none; overflow: visible; border: 0; padding: 0; font-size: 15px; line-height: 1.75;
}
#panel-inner .preview > pre, .delivery-reader > pre { white-space: pre-wrap; overflow-wrap: anywhere; }
#panel-inner .preview .report pre { max-height: none; overflow-x: auto; }
.delivery-bar {
  display: flex; align-items: center; justify-content: flex-end; gap: 8px; background: var(--surface);
  padding-block: 8px; border-bottom: 1px solid var(--border);
}
#panel-inner .delivery-bar, .delivery-reader .delivery-bar { position: sticky; top: 0; z-index: 1; }
#panel-inner .delivery-bar { top: -18px; }
.preview .delivery-bar { flex-wrap: wrap; }
.delivery-bar strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
.delivery-reader {
  width: 96vw; height: 95dvh; max-width: none; max-height: none; padding: 0; border: 1px solid var(--border); border-radius: 14px;
  background: var(--surface); color: var(--text); overscroll-behavior: contain; overflow: auto;
}
.delivery-reader::backdrop { background: rgb(0 0 0 / 42%); }
.delivery-reader .delivery-bar { padding: 10px 18px; }
.delivery-reader > .report, .delivery-reader > pre {
  width: min(48rem, 90%); margin: 24px auto 64px; font-size: 17px; line-height: 1.8;
}
.delivery-reader img, #panel-inner .preview .report img { max-width: 100%; }
.delivery-reader table, #panel-inner .preview .report table { display: block; overflow-x: auto; }
.consent-group { margin: 5px 0 0 14px; }
`;

export const NEXT_DOCUMENT_JS = `
${handedFilesIn.toString()}

/** Keep the record's path for identification, including when two folders have the same filename. */
function documentLabel(row, path, size, note, showFolder) {
  var name = path.split("/").pop() || path, doc = /[.](md|pdf)$/i.exec(name);
  row.setAttribute("title", path);
  if (doc) row.setAttribute("data-document", doc[1].toUpperCase());
  var label = el("span", "file-name", name + (note ? " — " + note : ""));
  if (showFolder && name !== path) label.appendChild(el("small", "file-folder", path.slice(0, -name.length)));
  row.appendChild(label);
  if (typeof size === "number") row.appendChild(el("span", "file-size", bytes(size)));
}

/** A description records what was handed in. It does not authorize opening a path on the currently selected box. */
function panelRequest(description, title) {
  var request = handedFilesIn(description), node = rich(request.text === title ? "" : request.text, "report");
  request.files.forEach(function (file) {
    var row = el("span", "request-file");
    documentLabel(row, file.path, file.sizeBytes);
    node.appendChild(row);
  });
  return node;
}

/** CommonMark normally reads the stars between a full-width colon and a word as opening.
 * Only close a matching plain label here. Let the parser handle escapes, links, code and pairing. */
function closeChineseLabel(state, silent) {
  var pos = state.pos, marks = state.delimiters, last = marks[marks.length - 1], first = marks[marks.length - 2];
  if (silent || state.src.slice(pos - 1, pos + 2) !== "：**" || !/[\\p{L}\\p{N}]/u.test(state.src.charAt(pos + 2))) return false;
  if (!first || !last.open || last.close || last.marker !== 42 || last.length !== 2 || first.token + 1 !== last.token || last.token !== state.tokens.length - 1) return false;
  if (!/[\\p{Script=Han}]/u.test(state.pending)) return false;
  for (var i = 0; i < 2; i++) {
    state.push("text", "", 0).content = "*";
    marks.push({ marker: 42, length: 2, token: state.tokens.length - 1, end: -1, open: false, close: true });
  }
  state.pos += 2;
  return true;
}
if (markdown) markdown.inline.ruler.before("emphasis", "chinese_label", closeChineseLabel);
`;
