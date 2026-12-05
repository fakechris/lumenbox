export const NEXT_FILE_ICONS_JS = `
function fileTypeKind(name, type) {
  if (type === "directory") return "directory";
  if (type !== "file") return "generic";
  var lower = String(name || "").toLowerCase(), dot = lower.lastIndexOf(".");
  if (dot < 0) return "generic";
  var ext = lower.slice(dot + 1), hasExt = function (values) { return values.indexOf(ext) >= 0; };
  if (["tar.gz", "tar.bz2", "tar.xz", "tar.zst"].some(function (suffix) { return lower.endsWith("." + suffix); })) return "archive";
  if (hasExt(["md", "markdown", "mdown", "mkd", "mdx"])) return "markdown";
  if (hasExt(["png", "jpg", "jpeg", "jfif", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "jxl", "psd", "tif", "tiff"])) return "image";
  if (ext === "pdf") return "pdf";
  if (hasExt(["txt", "text", "log"])) return "text";
  if (hasExt(["doc", "docx", "docm", "odt", "rtf", "pages"])) return "document";
  if (hasExt(["xls", "xlsx", "xlsm", "xlsb", "ods", "csv", "tsv", "numbers"])) return "spreadsheet";
  if (hasExt(["ppt", "pptx", "pptm", "pps", "ppsx", "potx", "odp", "key"])) return "presentation";
  if (hasExt(["mp3", "wav", "ogg", "oga", "flac", "aac", "m4a", "opus", "wma", "aiff", "mid", "midi"])) return "audio";
  if (hasExt(["mp4", "mov", "webm", "mkv", "avi", "mpeg", "mpg", "m4v", "wmv", "flv", "3gp"])) return "video";
  if (hasExt(["tar", "zip", "tgz", "gz", "bz2", "xz", "7z", "rar", "zst", "lz", "lz4", "lzma", "cab", "arj", "iso"])) return "archive";
  if (hasExt([
    "json", "jsonl", "ndjson", "yaml", "yml", "xml", "html", "css", "scss",
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "pyi", "sh", "bash", "zsh", "fish", "sql",
    "toml", "ini", "env", "conf", "cfg", "properties", "go", "rs", "java", "kt", "c", "h",
    "cpp", "hpp", "cs", "rb", "php", "swift", "dart", "vue", "svelte", "graphql", "proto", "diff", "patch",
    "ipynb", "rst", "tex", "lock", "r", "lua", "ex", "exs", "erl", "hs", "pl", "perl"
  ])) return "code";
  return "generic";
}

function fileTypeIcon(name, type) {
  var kind = fileTypeKind(name, type), drawings = {
    directory: '<path d="M1.5 4.4h4.6l1.4 1.5h7v6.6a1 1 0 0 1-1 1H2.5a1 1 0 0 1-1-1z"/><path d="M1.5 4.4v-1a1 1 0 0 1 1-1h3.4l1.6 2"/>',
    markdown: '<path d="M3.2 1.5h6.1L13 5.2v9.3H3.2zM9.3 1.5v3.7H13"/><path d="M4.8 8h.8v2.2L6.8 9l1.2 1.2V8h.8M4.8 12h5.4"/>',
    image: '<path d="M3.2 1.5h6.1L13 5.2v9.3H3.2zM9.3 1.5v3.7H13"/><circle cx="6" cy="7.2" r="1"/><path d="m4.3 12 2.5-2.8 1.6 1.5 1.2-1.2 1.8 2.5"/>',
    document: '<path d="M3.2 1.5h6.1L13 5.2v9.3H3.2zM9.3 1.5v3.7H13"/><path d="M5.2 7.5h5.6M5.2 9.5h5.6M5.2 11.5h4"/>',
    spreadsheet: '<path d="M3.2 1.5h6.1L13 5.2v9.3H3.2zM9.3 1.5v3.7H13"/><path d="M4.8 7.4h6.4M4.8 9.5h6.4M4.8 11.6h6.4M7 7.4v4.2M9.1 7.4v4.2"/>',
    presentation: '<rect x="1.8" y="2.5" width="12.4" height="8" rx="1"/><path d="M8 10.5v2.4M5.3 13h5.4M4.2 8l2.2-2 2 1.2 3-2.1"/>',
    pdf: '<path d="M3.2 1.5h6.1L13 5.2v9.3H3.2zM9.3 1.5v3.7H13"/><path d="M5 11V7.5h1a.9.9 0 0 1 0 1.8H5M8 11V7.5h.7a1.75 1.75 0 0 1 0 3.5zM11 11V7.5h2"/>',
    audio: '<path d="M9.5 3v7.3a1.6 1.6 0 1 1-1-1.5V5.1l4.4-1v5.7a1.6 1.6 0 1 1-1-1.5V2z"/>',
    video: '<rect x="1.5" y="3" width="9.7" height="10" rx="1.2"/><path d="m11.2 6 3.3-1.7v7.4L11.2 10zM5.2 5.5v5l3.8-2.5z"/>',
    archive: '<path d="M2 4h12v9.5H2zM1.5 2.5h13v2h-13zM6.5 4.5v2h3v-2M8 6.5v1.1M8 9v.8M8 11v.8"/>',
    code: '<path d="M3.2 1.5h6.1L13 5.2v9.3H3.2zM9.3 1.5v3.7H13"/><path d="m6.7 7.7-1.5 1.5 1.5 1.5M9.4 7.7l1.5 1.5-1.5 1.5"/>',
    text: '<path d="M3.2 1.5h6.1L13 5.2v9.3H3.2zM9.3 1.5v3.7H13"/><path d="M5 7.2h6M8 7.2v3.1M5 12h6"/>',
    generic: '<circle cx="8" cy="8" r="6.3"/><path d="M5.9 6a2.2 2.2 0 1 1 3.6 1.7c-.9.7-1.5 1-1.5 2.3M8 12.3h.01"/>'
  };
  var icon = el("span", "file-type-icon file-type-icon--" + kind);
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">' + drawings[kind] + '</svg>';
  return icon;
}
`;
